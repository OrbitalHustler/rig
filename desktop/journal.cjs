const { randomUUID } = require("node:crypto");
const { createServer } = require("node:net");
const { statSync } = require("node:fs");
const { join } = require("node:path");
const { generate, ExcerptTooLarge } = require("./journal-keeper.cjs");

function check(ok) {
	if (!ok) throw new Error("Journal unavailable");
}

function text(value) {
	return typeof value === "string" && value.trim().length > 0;
}

function validate(saved, rig, valid) {
	check(
		saved.rig === rig && valid(saved.threadId) && Array.isArray(saved.entries),
	);
	let observed = 0;
	let published = 0;
	for (const entry of saved.entries) {
		check(
			entry.from === published &&
				Number.isSafeInteger(entry.to) &&
				entry.to > observed &&
				text(entry.firstTurnId) &&
				text(entry.lastTurnId) &&
				text(entry.fingerprint) &&
				Number.isSafeInteger(entry.timestampMs) &&
				(entry.body === null || text(entry.body)),
		);
		observed = entry.to;
		if (entry.body !== null) published = observed;
	}
	check(observed === saved.observed && published === saved.published);
}

// Only the explicit desktop action carries this authority. Missing discovery
// data must never turn an automatic request into a manual one.
const manualAction = Symbol("manual");

// Linux releases an abstract address even on SIGKILL. No messages or
// credentials pass over these sockets. A surviving worker keeps its own lock.
async function owned(name, work) {
	const server = createServer((socket) => socket.destroy());
	try {
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(`\0rig-review-${name}`, resolve);
		});
	} catch (error) {
		if (error.code === "EADDRINUSE") return { outcome: "held" };
		throw error;
	}
	try {
		return await work();
	} finally {
		server.close();
	}
}

const automaticTurns = 5;
const idleMs = 5 * 60 * 1000;

function reviewWindow(turns, observed, manual, nowMs) {
	let to = observed;
	while (turns[to]?.status === "completed") to++;
	const active = to < turns.length;
	if (active && (to !== turns.length - 1 || turns[to].status !== "inProgress"))
		return { outcome: "incomplete" };
	if (to === observed) return { outcome: "current" };
	if (manual || to - observed >= automaticTurns) return { to };

	const seconds = turns[to - 1].completedAt;
	if (
		!active &&
		Number.isSafeInteger(seconds) &&
		seconds > 0 &&
		seconds * 1000 <= nowMs - idleMs
	)
		return { to };
	return { outcome: "deferred" };
}

function pipeline({
	profile,
	verify,
	run,
	valid,
	closing = () => false,
	execute,
	signal,
}) {
	function available() {
		check(!signal.aborted && !closing());
	}
	async function request(binary, args, input, commit = false) {
		available();
		// A commit already dispatched may have succeeded. Drain it on close.
		const { code, stdout } = await run(
			binary,
			args,
			input,
			commit ? undefined : signal,
		);
		if (binary === "rig-core" && !commit) verify?.();
		check(code === 0);
		return JSON.parse(stdout);
	}
	async function store(operation) {
		const reply = await request(
			"rig-core",
			["bridge", join(profile, "pages.sqlite")],
			`${JSON.stringify({ id: 1, ...operation })}\n`,
			operation.op === "journalCommit" ||
				operation.op === "setJournalLink" ||
				(operation.op === "journalAuto" && operation.action === "set"),
		);
		check(reply.id === 1 && !reply.error && reply.value);
		return reply.value;
	}
	async function history(saved, action, ...flags) {
		const reply = await request("rig", [
			"conversation",
			action,
			saved.rig,
			"--profile",
			profile,
			...flags,
		]);
		check(
			reply.id === saved.rig &&
				reply.threadId === saved.threadId &&
				Array.isArray(reply.turns),
		);
		return reply;
	}
	async function headers(saved) {
		const { turns } = await history(saved, "turns");
		const ids = new Set();
		for (const turn of turns) {
			check(text(turn.id) && !ids.has(turn.id));
			ids.add(turn.id);
		}
		return turns;
	}
	async function index(saved) {
		const turns = await headers(saved);
		for (const entry of saved.entries) {
			check(
				turns[entry.from]?.id === entry.firstTurnId &&
					turns[entry.to - 1]?.id === entry.lastTurnId,
			);
		}
		check(
			turns.slice(0, saved.observed).every((t) => t.status === "completed"),
		);
		return turns;
	}
	async function range(
		saved,
		turns,
		{ from, to, firstTurnId, lastTurnId, fingerprint },
	) {
		check(turns[from]?.id === firstTurnId && turns[to - 1]?.id === lastTurnId);
		const reply = await history(
			saved,
			"range",
			"--from",
			firstTurnId,
			"--through",
			lastTurnId,
			...(fingerprint ? ["--fingerprint", fingerprint] : []),
		);
		check(
			text(reply.fingerprint) &&
				(!fingerprint || fingerprint === reply.fingerprint) &&
				reply.turns.length === to - from &&
				reply.turns.every(
					(t, i) =>
						t.status === "completed" &&
						t.id === turns[from + i].id &&
						turns[from + i].status === "completed" &&
						Array.isArray(t.messages),
				),
		);
		return reply;
	}
	async function snapshot(rig) {
		check(valid(rig));
		const saved = await store({ op: "journal", rig });
		validate(saved, rig, valid);
		return saved;
	}
	function review(rig, version) {
		const attempt = randomUUID();
		return owned(attempt, () => reviewOnce(rig, version, attempt));
	}
	async function reviewOnce(rig, version, attempt) {
		const manual = version === manualAction;
		const saved = await snapshot(rig);
		const state = await store({ op: "journalAuto", action: "status", rig });
		if (state.held) return { outcome: "held" };
		if (
			!manual &&
			(!text(version) || !state.enabled || state.version !== version)
		)
			return { outcome: "refused" };
		const turns = await index(saved);
		const { threadId, observed, published: from } = saved;
		const window = reviewWindow(turns, observed, manual, Date.now());
		if (window.outcome) return window;
		const { to } = window;
		// Quiet observations suppress repeated requests but remain evidence
		// for the next publication. Freeze the upper bound across generation.
		const span = {
			from,
			to,
			firstTurnId: turns[from].id,
			lastTurnId: turns[to - 1].id,
		};
		const excerpt = await range(saved, turns, span);
		async function admit() {
			const claim = await store({
				op: "journalAuto",
				action: "claim",
				rig,
				version: state.version,
				expected: observed,
				manual,
				attempt,
			});
			check(claim.attempt === attempt);
			available();
		}
		available();
		let body;
		try {
			body = await generate(
				{ turns: excerpt.turns, signal, admit, verify },
				execute,
			);
		} catch (error) {
			if (error instanceof ExcerptTooLarge) return { outcome: "tooLarge" };
			throw error;
		}
		check(body === null || text(body));
		const evidence = { ...span, fingerprint: excerpt.fingerprint };
		await range(saved, await index(saved), evidence);
		const receipt = await store({
			op: "journalCommit",
			attempt,
			rig,
			threadId,
			expected: observed,
			...evidence,
			body,
		});
		check(
			receipt.observed === to &&
				receipt.published === (body === null ? from : to),
		);
		return { outcome: body === null ? "quiet" : "published" };
	}
	async function source(rig, to) {
		const saved = await snapshot(rig);
		const { entries } = saved;
		const entry = entries.find((e) => e.to === to && e.body !== null);
		check(entry);
		const { turns } = await range(saved, await headers(saved), entry);
		return { turns };
	}
	return { available, store, snapshot, review, source };
}

module.exports = function createJournal({
	profile,
	verify,
	run,
	valid,
	closing,
	execute,
}) {
	const controller = new AbortController();
	const { signal } = controller;
	const active = new Set();
	let generation;
	let linkWrite;
	const { available, store, snapshot, review, source } = pipeline({
		profile,
		verify,
		run,
		valid,
		closing,
		execute,
		signal,
	});

	async function control(rig, change) {
		if (change) {
			const { mode, version, attempt } = change;
			check(["enable", "pause", "resolve"].includes(mode) && text(version));
			return store({
				op: "journalAuto",
				action: "set",
				rig,
				mode,
				version,
				attempt,
			});
		}
		const state = await store({ op: "journalAuto", action: "status", rig });
		try {
			const { code, stdout } = await run(
				"rig",
				["core", "journal", rig, "--profile", profile],
				undefined,
				signal,
			);
			const result = JSON.parse(stdout);
			check(code === 0 && result.rig === rig);
			return {
				...state,
				online: true,
				failed: result.failed === state.version,
			};
		} catch {
			verify?.();
			return { ...state, online: false };
		}
	}
	async function perform(action, rig, to) {
		if (action === "journalAuto") return control(rig, to);
		if (action === "journalNow") {
			const result = await review(rig, to);
			check(result.outcome !== "held" && result.outcome !== "refused");
			return result;
		}
		if (action === "journalSource") return source(rig, to);
		const { observed, published, entries } = await snapshot(rig);
		return { observed, published, entries };
	}
	async function links(page, change) {
		check(Number.isSafeInteger(page) && page > 0);
		if (change === undefined) {
			// A new page can mount while the old page's write is still committing.
			if (linkWrite) await linkWrite.catch(() => {});
			return store({ op: "journalLinks", page });
		}
		const { rig, to, linked } = change;
		check(
			!linkWrite &&
				valid(rig) &&
				Number.isSafeInteger(to) &&
				to > 0 &&
				typeof linked === "boolean",
		);
		linkWrite = store({ op: "setJournalLink", page, rig, to, linked });
		try {
			return await linkWrite;
		} finally {
			linkWrite = undefined;
		}
	}
	async function dispatch(action, rig, to) {
		available();
		check(
			(action === "journalLinks" || valid(rig)) &&
				active.size < 4 &&
				(action !== "journalNow" || !generation),
		);
		const task =
			action === "journalLinks" ? links(rig, to) : perform(action, rig, to);
		active.add(task);
		if (action === "journalNow") {
			generation = task;
		}
		try {
			return await task;
		} catch {
			throw new Error("Journal unavailable. Refresh and try again.");
		} finally {
			active.delete(task);
			if (generation === task) generation = undefined;
		}
	}
	return {
		journalLinks: (page, change) => dispatch("journalLinks", page, change),
		journalAuto: (rig, change) => dispatch("journalAuto", rig, change),
		journal: (rig) => dispatch("journal", rig),
		journalSource: (rig, to) => dispatch("journalSource", rig, to),
		journalNow: (rig) => dispatch("journalNow", rig, manualAction),
		stop() {
			controller.abort();
			return Promise.allSettled([...active]);
		},
	};
};

module.exports.reviewAutomatic = (options, rig, version) => {
	const { dev, ino } = statSync(options.profile, { bigint: true });
	return owned(`auto-${dev}-${ino}`, () =>
		pipeline(options).review(rig, version),
	);
};
