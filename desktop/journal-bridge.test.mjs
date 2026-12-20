import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import createJournal from "./journal.cjs";

const rig = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const threadId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const turn = (id, status = "completed") => ({
	id,
	status,
	messages: [{ role: "assistant", text: "same", phase: null }],
});
const reply = (value) => ({ code: 0, stdout: JSON.stringify(value) });

function fixture() {
	const saved = { rig, threadId, observed: 0, published: 0, entries: [] };
	const f = {
		saved,
		turns: [turn("a")],
		requests: [],
		calls: [],
		commits: [],
		generate: () => "# Update",
		closing: false,
		async run(binary, args, input, signal) {
			f.requests.push(args);
			if (binary === "rig-pages") {
				assert.deepEqual(args, ["/fixture/pages.sqlite"]);
				const { id, op, rig: key, ...data } = JSON.parse(input);
				assert.equal(key, rig);
				assert.equal(id, 1);
				if (op === "journal") return reply({ id, value: saved });
				assert.equal(op, "journalCommit");
				assert.equal(signal, undefined);
				f.commits.push(data);
				const { threadId: thread, expected, ...entry } = data;
				assert.equal(thread, threadId);
				if (expected !== saved.observed || entry.from !== saved.published)
					return reply({ id, error: true });
				saved.entries.push({ ...entry, timestampMs: 100 });
				saved.observed = entry.to;
				if (entry.body !== null) saved.published = entry.to;
				await f.afterCommit?.();
				return reply({
					id,
					value: { observed: saved.observed, published: saved.published },
				});
			}
			assert.equal(binary, "rig");
			assert.ok(signal instanceof AbortSignal);
			const action = args[1];
			assert.deepEqual(args.slice(0, 5), [
				"conversation",
				action,
				rig,
				"--profile",
				"/fixture",
			]);
			const base = { id: rig, threadId };
			if (action === "turns")
				return reply({
					...base,
					turns: f.turns.map(({ id, status }) => ({ id, status })),
				});
			assert.equal(action, "range");
			assert.equal(args[5], "--from");
			assert.equal(args[7], "--through");
			const position = (id) => f.turns.findIndex((t) => t.id === id);
			const turns = f.turns.slice(position(args[6]), position(args[8]) + 1);
			const fingerprint = createHash("sha256")
				.update(JSON.stringify(turns))
				.digest("hex");
			await f.onRange?.();
			return reply({ ...base, turns, fingerprint });
		},
	};
	f.service = createJournal({
		profile: "/fixture",
		valid: (id) => [rig, threadId].includes(id),
		closing: () => f.closing,
		run: (...args) => f.run(...args),
		generate: (request) => {
			f.calls.push(request.turns);
			return f.generate(request);
		},
	});
	return f;
}

test("quiet overlap, frozen upper bound, exact published source and current", async () => {
	const f = fixture();
	const { journal, journalNow, journalSource } = f.service;
	assert.deepEqual(await journal(rig), {
		observed: 0,
		published: 0,
		entries: [],
	});
	assert.equal(f.requests.length, 1);
	f.generate = () => null;
	assert.deepEqual(await journalNow(rig), { outcome: "quiet" });
	assert.equal((await journal(rig)).published, 0);
	await assert.rejects(journalSource(rig, 1));
	f.turns.push(turn("b", "inProgress"));
	assert.deepEqual(await journalNow(rig), { outcome: "current" });
	f.turns[1].status = "completed";
	f.generate = () => {
		f.turns.push(turn("c"));
		return "Decision";
	};
	assert.deepEqual(await journalNow(rig), { outcome: "published" });
	assert.deepEqual(f.calls, [[turn("a")], [turn("a"), turn("b")]]);
	assert.equal(f.commits[1].expected, 1);
	assert.equal(f.commits[1].from, 0);
	assert.equal(f.commits[1].to, 2);
	const { fingerprint } = f.commits[1];
	assert.deepEqual(await journalSource(rig, 2), {
		turns: [turn("a"), turn("b")],
	});
	assert.deepEqual(f.requests.at(-1).slice(9), ["--fingerprint", fingerprint]);
	f.generate = () => "Next";
	await journalNow(rig);
	assert.deepEqual(f.calls.at(-1), [turn("c")]);
	assert.deepEqual(
		(await journal(rig)).entries.map((e) => e.body),
		[null, "Decision", "Next"],
	);
	f.turns[1].messages[0].text = "rewritten";
	await assert.rejects(journalSource(rig, 2));
	f.turns[0].id = "replaced";
	await assert.rejects(journalNow(rig));
	assert.equal(f.calls.length, 3);
});

test("interior rewrite during generation fails recheck before CAS", async () => {
	const f = fixture();
	f.turns.push(turn("b"), turn("c"));
	f.generate = () => {
		f.turns[1].messages[0].text = "changed";
		return "old";
	};
	await assert.rejects(f.service.journalNow(rig));
	assert.equal(f.commits.length, 0);
	assert.deepEqual(f.requests.at(-1).slice(5, 10), [
		"--from",
		"a",
		"--through",
		"c",
		"--fingerprint",
	]);
});

test("a lost commit receipt reconciles on retry without regeneration", async () => {
	const f = fixture();
	f.afterCommit = () => {
		throw Error("lost");
	};
	await assert.rejects(f.service.journalNow(rig));
	assert.deepEqual(await f.service.journalNow(rig), { outcome: "current" });
	assert.equal(f.calls.length, 1);
	assert.equal(f.saved.entries.length, 1);
});

test("reject malformed storage, gaps, duplicates, and oversized input before generation", async () => {
	for (const change of [
		(f) => {
			f.run = () => reply({ id: 2, value: f.saved });
		},
		(f) => {
			f.saved.threadId = rig;
		},
		(f) => {
			f.saved.observed = 1;
		},
		(f) => {
			f.turns.push(turn("a"));
		},
		(f) => {
			f.turns.unshift(turn("b", "failed"));
		},
		(f) => {
			f.turns[0].messages[0].text = "界".repeat(100000);
		},
	]) {
		const f = fixture();
		change(f);
		await assert.rejects(f.service.journalNow(rig));
		assert.equal(f.calls.length, 0);
	}
});

test("failed generation, invalid output and competing progress cannot publish", async () => {
	for (const result of [
		() => undefined,
		() => " ",
		() => {
			throw Error("private text");
		},
		(f) => {
			f.saved.observed = 1;
			return "stale";
		},
	]) {
		const f = fixture();
		f.generate = () => result(f);
		await assert.rejects(f.service.journalNow(rig), {
			message: "Journal unavailable. Refresh and try again.",
		});
		assert.equal(f.saved.entries.length, 0);
	}
});

test("closing gates generation, veto restores access, stop aborts held keeper", async () => {
	const f = fixture();
	f.onRange = () => {
		f.closing = true;
	};
	await assert.rejects(f.service.journalNow(rig));
	assert.equal(f.calls.length, 0);
	f.closing = false;
	f.onRange = undefined;
	const started = Promise.withResolvers();
	f.generate = ({ signal }) =>
		new Promise((resolve) => {
			signal.addEventListener("abort", () => resolve("late"));
			started.resolve();
		});
	const task = f.service.journalNow(rig);
	await started.promise;
	await assert.rejects(f.service.journalNow(rig));
	assert.equal((await f.service.journal(rig)).observed, 0);
	await f.service.stop();
	await assert.rejects(task);
	await assert.rejects(f.service.journal(rig));
	assert.equal(f.commits.length, 0);
});

test("shutdown drains an admitted commit", async () => {
	const f = fixture();
	const started = Promise.withResolvers();
	const done = Promise.withResolvers();
	f.afterCommit = () => {
		started.resolve();
		return done.promise;
	};
	const task = f.service.journalNow(rig);
	await started.promise;
	const stopped = f.service.stop();
	done.resolve();
	assert.deepEqual(await task, { outcome: "published" });
	assert.equal((await stopped)[0].status, "fulfilled");
});

test("link reads wait for writes across navigation even after a lost receipt", async () => {
	const f = fixture();
	let saved = false;
	for (const linked of [true, false]) {
		const gate = Promise.withResolvers();
		const calls = [];
		f.run = async (binary, args, input, signal) => {
			assert.equal(binary, "rig-pages");
			assert.deepEqual(args, ["/fixture/pages.sqlite"]);
			const request = JSON.parse(input);
			calls.push(request.op);
			if (request.op === "journalLinks")
				return reply({ id: 1, value: { saved } });
			assert.deepEqual(request, {
				id: 1,
				op: "setJournalLink",
				page: 2,
				rig,
				to: 3,
				linked,
			});
			assert.equal(signal, undefined);
			await gate.promise;
			saved = linked;
			if (linked) throw Error("lost");
			return reply({ id: 1, value: true });
		};
		const write = f.service.journalLinks(2, { rig, to: 3, linked });
		const read = f.service.journalLinks(2);
		assert.deepEqual(calls, ["setJournalLink"]);
		gate.resolve();
		if (linked) await assert.rejects(write);
		else await write;
		assert.deepEqual(await read, { saved: linked });
		assert.deepEqual(calls, ["setJournalLink", "journalLinks"]);
	}
	assert.deepEqual(f.calls, []);
});
