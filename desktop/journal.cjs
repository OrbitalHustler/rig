const { join } = require("node:path");

class JournalError extends Error {}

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

module.exports = function createJournal({
	profile,
	run,
	valid,
	closing,
	generate = (request) => require("./journal-keeper.cjs").generate(request),
}) {
	const controller = new AbortController();
	const { signal } = controller;
	const active = new Set();
	let generation;
	let linkWrite;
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
		check(code === 0);
		return JSON.parse(stdout);
	}
	async function store(operation) {
		const reply = await request(
			"rig-pages",
			[join(profile, "pages.sqlite")],
			`${JSON.stringify({ id: 1, ...operation })}\n`,
			operation.op === "journalCommit" || operation.op === "setJournalLink",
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
	async function index(saved) {
		const { turns } = await history(saved, "turns");
		const ids = new Set();
		for (const turn of turns) {
			check(text(turn.id) && !ids.has(turn.id));
			ids.add(turn.id);
		}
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
	async function update(saved) {
		const turns = await index(saved);
		const { rig, threadId, observed, published: from } = saved;
		let to = observed;
		while (turns[to]?.status === "completed") to++;
		if (
			to < turns.length &&
			(to !== turns.length - 1 || turns[to].status !== "inProgress")
		)
			throw new JournalError("The journal cannot skip incomplete turns.");
		if (to === observed) return { outcome: "current" };
		// Quiet observations suppress repeated requests but remain evidence
		// for the next publication. Freeze the upper bound across generation.
		const span = {
			from,
			to,
			firstTurnId: turns[from].id,
			lastTurnId: turns[to - 1].id,
		};
		const excerpt = await range(saved, turns, span);
		if (Buffer.byteLength(JSON.stringify(excerpt.turns)) > 256 * 1024)
			throw new JournalError(
				"The conversation excerpt exceeds the 256 KiB journal limit.",
			);
		available();
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
		const body = await generate({ turns: excerpt.turns, signal: deadline });
		check(
			!deadline.aborted &&
				(body === null || (text(body) && Buffer.byteLength(body) <= 65536)),
		);
		const evidence = { ...span, fingerprint: excerpt.fingerprint };
		await range(saved, await index(saved), evidence);
		const receipt = await store({
			op: "journalCommit",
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
	async function perform(action, rig, to) {
		const saved = await store({ op: "journal", rig });
		validate(saved, rig, valid);
		const { observed, published, entries } = saved;
		if (action === "journal") return { observed, published, entries };
		if (action === "journalNow") return update(saved);
		const entry = entries.find((e) => e.to === to && e.body !== null);
		check(entry);
		const { turns } = await range(saved, await index(saved), entry);
		return { turns };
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
		if (action === "journalNow") generation = task;
		try {
			return await task;
		} catch (error) {
			if (error instanceof JournalError) throw error;
			throw new Error("Journal unavailable. Refresh and try again.");
		} finally {
			active.delete(task);
			if (generation === task) generation = undefined;
		}
	}
	return {
		journalLinks: (page, change) => dispatch("journalLinks", page, change),
		journal: (rig) => dispatch("journal", rig),
		journalSource: (rig, to) => dispatch("journalSource", rig, to),
		journalNow: (rig) => dispatch("journalNow", rig),
		stop() {
			controller.abort();
			return Promise.allSettled(active);
		},
	};
};
