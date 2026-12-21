import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import createJournal from "./journal.cjs";

const rig = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
	threadId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const turn = (id, text = "Done") => ({
	id,
	status: "completed",
	completedAt: 1700000000,
	messages: [{ role: "assistant", text, phase: null }],
});

function setup(t) {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1800000000000 });
	const profile = mkdtempSync(join(tmpdir(), "rig-auto-"));
	const path = join(profile, "pages.sqlite");
	function pages(input) {
		return execFileSync("target/debug/rig-core", ["bridge", path], {
			env: {},
			input,
			encoding: "utf8",
		});
	}
	pages('{"id":1,"op":"create","token":"page"}\n');
	const db = new DatabaseSync(path);
	db.prepare(
		"INSERT INTO conversations(rig,page,cwd,account,root,session,provider) VALUES(?,1,'nodes/1','Local','fixture',?,'codex')",
	).run(rig, threadId);
	const f = {
		db,
		turns: [turn("a")],
		calls: [],

		reads: 0,
		generate: () => null,
		async restart() {
			await f.service?.stop();
			f.options = {
				profile,
				valid: Boolean,

				closing: () => !!f.closing,
				execute: (input) => {
					const turns = JSON.parse(input);
					f.calls.push(turns.map((t) => t.id));
					return f.generate();
				},
				async run(binary, args, input, signal) {
					if (binary === "rig-core") {
						assert.deepEqual(args, ["bridge", path]);
						const request = JSON.parse(input);
						await f.before?.(request);
						signal?.throwIfAborted();
						const stdout = pages(input);
						await f.after?.(request);
						return { code: 0, stdout };
					}
					assert.equal(binary, "rig");
					if (args[0] === "core") return { code: 1, stdout: "{}" };
					assert.ok(["turns", "range"].includes(args[1]));
					f.reads++;
					const turns =
						args[1] === "turns"
							? f.turns
							: f.turns.slice(
									f.turns.findIndex((t) => t.id === args[6]),
									f.turns.findIndex((t) => t.id === args[8]) + 1,
								);
					return {
						code: 0,
						stdout: JSON.stringify({
							id: rig,
							threadId,
							turns,
							fingerprint: "proof",
						}),
					};
				},
			};
			f.service = createJournal(f.options);
			await setImmediate();
		},
		async check(outcome) {
			const { version } = await f.status();
			const result = await createJournal.reviewAutomatic(
				{ ...f.options, signal: new AbortController().signal },
				rig,
				version,
			);
			assert.equal(result.outcome, outcome);
		},
		status: () => f.service.journalAuto(rig),
		async set(mode) {
			const { version, attempt } = await f.status();
			await f.service.journalAuto(rig, { mode, version, attempt });
			await setImmediate();
		},
		async tick() {
			t.mock.timers.tick(31000);
			await setImmediate();
		},
	};
	t.after(async () => {
		await f.service?.stop();
		db.close();
		rmSync(profile, { recursive: true });
	});
	return f;
}

test("desktop never schedules, and legacy consent cannot start Core", async (t) => {
	const f = setup(t);
	await f.restart();
	await f.set("enable");
	await f.restart();
	await f.tick();
	assert.equal(f.reads, 0);
	assert.equal((await f.status()).online, false);
	f.db.exec("UPDATE journal_auto SET binding=substr(binding,6)");
	assert.equal((await f.status()).enabled, false);
	await f.set("enable");
	assert.equal((await f.status()).enabled, true);
	f.db.exec("UPDATE conversations SET root='other'");
	await assert.rejects(f.status());
});

test("a concurrent enable invalidates a manual snapshot before admission", async (t) => {
	const f = setup(t);
	await f.restart();
	const gate = Promise.withResolvers();
	const entered = Promise.withResolvers();
	f.before = ({ action }) => {
		if (action === "claim") {
			entered.resolve();
			return gate.promise;
		}
	};
	const task = f.service.journalNow(rig);
	await entered.promise;
	await f.set("enable");
	gate.resolve();
	await assert.rejects(task);
	assert.deepEqual(f.calls, []);
});

test("manual admission prevents enable and resolution through a lost result", async (t) => {
	const f = setup(t);
	await f.restart();
	const entered = Promise.withResolvers();
	const pending = Promise.withResolvers();
	f.generate = () => {
		entered.resolve();
		return pending.promise;
	};
	const task = f.service.journalNow(rig);
	await entered.promise;
	assert.equal((await f.status()).running, true);
	await assert.rejects(f.set("resolve"));
	await assert.rejects(f.set("enable"));
	pending.reject(Error("lost"));
	await assert.rejects(task);
	await f.restart();
	const state = await f.status();
	assert.equal(state.held, true);
	assert.equal(state.running, false);
	await assert.rejects(f.set("enable"));
	await assert.rejects(f.service.journalNow(rig));
	await assert.rejects(
		f.service.journalAuto(rig, {
			mode: "resolve",
			version: state.version,
			attempt: crypto.randomUUID(),
		}),
	);
	await f.set("resolve");
	assert.equal((await f.status()).enabled, false);
	assert.deepEqual(f.calls, [["a"]]);
});

test("a lost enabled manual review also blocks automatic catchup", async (t) => {
	const f = setup(t);
	f.turns = [];
	await f.restart();
	await f.set("enable");
	f.turns = [turn("a")];
	f.generate = () => {
		throw Error("handoff");
	};
	await assert.rejects(f.service.journalNow(rig));
	f.turns.push(turn("b"));
	await f.restart();
	await f.tick();
	assert.equal(f.calls.length, 1);
	assert.equal((await f.status()).held, true);
});

test("preflight rejects excessive message count without admission", async (t) => {
	const f = setup(t);
	f.turns[0].messages = Array(4096).fill(turn("a").messages[0]);
	await f.restart();
	await f.set("enable");
	assert.deepEqual(await f.service.journalNow(rig), { outcome: "tooLarge" });
	assert.equal(f.calls.length, 0);
	assert.equal((await f.status()).held, false);
});

test("pause after admission permits the matching quiet commit", async (t) => {
	const f = setup(t);
	await f.restart();
	await f.set("enable");
	const entered = Promise.withResolvers();
	const gate = Promise.withResolvers();
	f.generate = () => {
		entered.resolve();
		return gate.promise;
	};
	const task = f.service.journalNow(rig);
	await entered.promise;
	await f.set("pause");
	gate.resolve(null);
	await task;
	await f.restart();
	const state = await f.status();
	assert.equal(state.enabled, false);
	assert.equal(state.held, false);
	assert.equal(state.observed, 1);
});

for (const lose of [false, true]) {
	test(`shutdown drains a dispatched Pause with a ${lose ? "lost" : "confirmed"} receipt`, async (t) => {
		const f = setup(t);
		f.turns = [];
		await f.restart();
		await f.set("enable");
		const entered = Promise.withResolvers();
		const gate = Promise.withResolvers();
		f.before = ({ mode }) => {
			if (mode === "pause") {
				entered.resolve();
				return gate.promise;
			}
		};
		f.after = ({ mode }) => {
			if (lose && mode === "pause") throw Error("lost receipt");
		};
		const pause = f.set("pause");
		await entered.promise;
		let closed = false;
		const stop = f.service.stop().then(() => {
			closed = true;
		});
		await setImmediate();
		assert.equal(closed, false);
		gate.resolve();
		if (lose) await assert.rejects(pause);
		else await pause;
		await stop;
		f.turns.push(turn("a"));
		await f.restart();
		assert.equal((await f.status()).enabled, false);
		assert.equal(f.calls.length, 0);
	});
}

test("explicit manual review while paused leaves automation paused", async (t) => {
	const f = setup(t);
	f.turns = [];
	await f.restart();
	await f.set("enable");
	await f.set("pause");
	f.turns.push(turn("a"));
	await f.restart();
	assert.deepEqual(f.calls, []);
	assert.deepEqual(await f.service.journalNow(rig), { outcome: "quiet" });
	f.turns.push(turn("b"));
	await f.restart();
	assert.equal((await f.status()).enabled, false);
	assert.deepEqual(f.calls, [["a"]]);
});

test("idle starts at the latest completion and survives restart at five minutes", async (t) => {
	const f = setup(t);
	const seconds = Date.now() / 1000;
	f.turns.push({ ...turn("b"), completedAt: seconds });
	await f.restart();
	await f.set("enable");
	t.mock.timers.tick(299999);
	await f.restart();
	await f.check("deferred");
	assert.deepEqual(f.calls, []);
	assert.equal((await f.service.journal(rig)).observed, 0);
	t.mock.timers.tick(1);
	await f.restart();
	await f.check("quiet");
	assert.deepEqual(f.calls, [["a", "b"]]);
	await f.restart();
	await f.check("current");
	assert.equal(f.calls.length, 1);
	assert.equal((await f.service.journal(rig)).observed, 2);
});

test("quiet resets count but keeps coverage after publication, including immediate manual review", async (t) => {
	const f = setup(t);
	f.generate = () => "First";
	await f.restart();
	await f.set("enable");
	await f.check("published");
	const fresh = (id) => ({ ...turn(id), completedAt: Date.now() / 1000 });
	f.generate = () => null;
	f.turns.push(...["b", "c", "d", "e"].map(fresh));
	await f.restart();
	await f.check("deferred");
	assert.deepEqual(f.calls, [["a"]]);
	f.turns.push(fresh("f"));
	await f.restart();
	await f.check("quiet");
	assert.equal((await f.service.journal(rig)).observed, 6);
	f.turns.push(fresh("g"));
	await f.restart();
	await f.check("deferred");
	assert.deepEqual(f.calls, [["a"], ["b", "c", "d", "e", "f"]]);
	f.generate = () => "Second";
	assert.deepEqual(await f.service.journalNow(rig), { outcome: "published" });
	assert.deepEqual(f.calls[2], ["b", "c", "d", "e", "f", "g"]);
	await f.restart();
	await f.check("current");
	assert.equal(f.calls.length, 3);
	assert.equal((await f.service.journal(rig)).published, 7);
});

test("gaps refuse, active tails and missing or invalid idle evidence defer cleanly", async (t) => {
	const f = setup(t);
	f.turns.push({ ...turn("b"), status: "failed" });
	await f.restart();
	await f.set("enable");
	await f.check("incomplete");
	f.turns[1].status = "inProgress";
	await f.check("deferred");
	f.turns[1].status = "completed";
	for (const time of [
		undefined,
		null,
		0,
		-1,
		1.5,
		"123",
		Date.now(),
		Date.now() / 1000 + 60,
	]) {
		f.turns[1].completedAt = time;
		await f.restart();
		await f.check("deferred");
	}
	assert.deepEqual(f.calls, []);
	assert.equal((await f.status()).held, false);
});
