import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { serve } from "./fixture-core.mjs";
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
	const owner = serve(profile);
	execFileSync("target/debug/rig", ["page", "create", "--profile", profile], {
		input: "",
		env: { HOME: profile },
	});
	const db = new DatabaseSync(path);
	db.prepare(
		"INSERT INTO conversations(rig,cwd,account,root,session,provider) VALUES(?,'nodes/1','Local','fixture',?,'codex')",
	).run(rig, threadId);

	const f = {
		turns: [turn("a")],
		calls: [],

		reads: 0,
		generate: () => null,
		async restart() {
			await f.service?.stop();
			f.options = {
				profile,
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
		await owner.stop();
		db.close();
		rmSync(profile, { recursive: true });
	});
	return f;
}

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

test("a lost manual review stays held across restart", async (t) => {
	const f = setup(t);
	f.turns = [];
	await f.restart();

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

	assert.deepEqual(await f.service.journalNow(rig), { outcome: "tooLarge" });
	assert.equal(f.calls.length, 0);
	assert.equal((await f.status()).held, false);
});
