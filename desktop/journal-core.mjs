import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	constants,
	copyFileSync,
	readFileSync,
	statSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import test from "node:test";

const core = resolve("target/debug/rig-core");
const options = (f) => ({ env: { HOME: f.home }, cwd: f.home, timeout: 5000 });
function cli(f, ...args) {
	const result = spawnSync(
		resolve("target/debug/rig"),
		[...args, "--profile", f.home],
		options(f),
	);
	return JSON.parse(result.stdout);
}

function wait(t, check, options) {
	return t.waitFor(() => assert.ok(check()), options);
}

async function start(t, f) {
	await f.stopFixture();
	const child = spawn(core, ["serve", "--profile", f.home], {
		...options(f),
		timeout: 0,
		stdio: ["ignore", "ignore", "inherit"],
	});
	const exited = once(child, "exit", { signal: AbortSignal.timeout(50000) });
	t.after(async () => {
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
			await exited;
		}
	});
	await wait(t, () => cli(f, "core", "status").pid === child.pid);
	return {
		child,
		async stop() {
			child.kill("SIGTERM");
			assert.deepEqual(await exited, [0, null]);
			f.startFixture();
		},
		async crash() {
			child.kill("SIGKILL");
			assert.deepEqual(await exited, [null, "SIGKILL"]);
		},
	};
}

function batch(f, prefix) {
	for (let i = 0; i < 5; i++)
		f.turns.push({ id: prefix + i, status: "completed" });
}

function ids(f) {
	return f.turns.map((turn) => turn.id);
}

async function gatedReview(t, f) {
	const pipe = join(f.root, "answer");
	execFileSync("/usr/bin/mkfifo", [pipe]);
	const service = await start(t, f);
	await wait(t, () => f.status().running, { timeout: 5000 });
	// The isolated keeper is waiting to read its scripted response.
	const answer = await t.waitFor(
		() => open(pipe, constants.O_WRONLY | constants.O_NONBLOCK),
		{ timeout: 5000 },
	);
	t.after(() => answer.close());
	return { service, answer };
}

export function coreScenarios(setup) {
	test("only the verified bridge can read and change journals with Core online", async (t) => {
		const f = await setup(t);
		const { rig } = f;
		const copy = join(f.home, "rig-core");
		copyFileSync(core, copy);
		const service = await start(t, f);
		function verified(op, fields) {
			assert.deepEqual(f.request(op, fields, copy), {
				id: 1,
				error: true,
				outcome: "notDispatched",
			});
			return f.store(op, fields);
		}
		assert.deepEqual(
			verified("journalAuto", { action: "next", after: "" }),
			{},
		);
		const { version } = verified("journalAuto", { rig, action: "status" });
		const paused = verified("journalAuto", {
			rig,
			action: "set",
			mode: "pause",
			version,
		});
		const attempt = crypto.randomUUID();
		const owner = createServer().listen(`\0rig-review-${attempt}`);
		await once(owner, "listening");
		t.after(() => owner.close());
		const claim = {
			rig,
			action: "claim",
			manual: true,
			expected: 0,
			attempt,
			version: paused.version,
		};
		assert.deepEqual(verified("journalAuto", claim), { attempt });
		const commit = {
			rig,
			expected: 0,
			from: 0,
			to: 1,
			firstTurnId: "a",
			lastTurnId: "a",
			fingerprint: "proof",
			body: "Saved",
			attempt,
		};
		assert.equal(
			f.request("journalCommit", { ...commit, attempt: crypto.randomUUID() })
				.error,
			true,
		);
		assert.equal(f.status().held, true);
		assert.equal(verified("journal", { rig }).observed, 0);
		assert.equal(verified("journalCommit", commit).published, 1);
		assert.equal(f.request("journalCommit", commit).error, true);
		assert.equal(f.status().held, false);
		const { id: page } = cli(f, "page", "create");
		const link = { rig, page, to: 1, linked: true };
		assert.deepEqual(f.request("setJournalLink", link, copy), {
			id: 1,
			error: true,
			outcome: "notDispatched",
		});
		assert.deepEqual(f.store("journalLinks", { page }).incoming, []);
		f.store("setJournalLink", link);
		assert.equal(
			verified("journalLinks", { page }).incoming[0].entry.body,
			"Saved",
		);
		f.store("setJournalLink", { ...link, linked: false });
		await service.stop();
		assert.equal(f.journal().entries.length, 1);
		assert.deepEqual(f.store("journalLinks", { page }).incoming, []);
		assert.deepEqual(f.inputs(), []);
	});

	test("a surviving one-shot publishes once through replacement Core", async (t) => {
		const f = await setup(t);
		batch(f, "restart");
		f.set("enable");
		const { service, answer } = await gatedReview(t, f);
		await service.crash();
		const replacement = await start(t, f);
		assert.equal(f.status().running, true);
		await answer.writeFile(JSON.stringify("Survived"));
		await answer.close();
		await wait(t, () => f.journal().published === f.turns.length, {
			timeout: 5000,
		});
		await replacement.stop();
		assert.equal(f.status().held, false);
		assert.deepEqual(
			f.journal().entries.map((e) => e.body),
			["Survived"],
		);
		assert.deepEqual(f.inputs(), [ids(f)]);
	});

	test("Core drains window-free publication across pause and service handoff", async (t) => {
		const f = await setup(t);
		batch(f, "first");
		const first = "019abc00-0000-7000-8000-000000000001";
		const next = "019abc00-0000-7000-8000-000000000002";
		f.turns.at(-1).id = first;
		f.turns.at(-1).completedAt = 1700000001;
		const batchIds = ids(f);
		const observed = f.db.prepare("SELECT turn FROM see WHERE rig=?");
		f.set("enable");
		const { service, answer } = await gatedReview(t, f);
		await wait(t, () => observed.get(f.rig)?.turn === first);
		assert.equal(
			cli(f, "wake", "inspect", f.rig, "--client-id", crypto.randomUUID())
				.error,
			"Unknown wait",
		);
		f.set("pause");
		const stopped = service.stop();
		await wait(t, () => !!cli(f, "core", "status").error);
		assert.equal(f.status().online, false);
		assert.equal(
			spawnSync(core, ["serve", "--profile", f.home], options(f)).status,
			1,
		);
		// The admitted editor can still read and act during drain. Even
		// a lost connection must not freeze the previous result as current.
		f.turns.push({ id: next, status: "inProgress", completedAt: null });
		f.disconnect();
		await wait(t, () => observed.get(f.rig)?.turn === next);
		await answer.writeFile(JSON.stringify("No window"));
		await answer.close();
		await stopped;
		assert.deepEqual(f.inputs(), [batchIds]);
		assert.deepEqual(
			f.journal().entries.map((e) => e.body),
			["No window"],
		);
		assert.equal(f.status().enabled, false);
		assert.equal(f.status().held, false);
		await (await start(t, f)).stop();
	});

	test("Core crash leaves a live worker, then a durable uncertain attempt", async (t) => {
		const f = await setup(t);
		batch(f, "more");
		f.answer("block");
		f.set("enable");
		const first = await start(t, f);
		await wait(t, () => f.inputs().length === 1, { timeout: 8000 });
		const pid = first.child.pid;
		const worker = Number(
			readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim(),
		);
		assert.ok(worker > 1);
		let live = true;
		t.after(() => {
			if (live) process.kill(worker, "SIGKILL");
		});
		await first.crash();
		const second = await start(t, f);
		assert.ok(f.status().running);
		assert.throws(() => f.set("resolve"));
		await f.expect("held");
		// A different key has no SQLite hold. Only the orphan's profile
		// lock can refuse this check before it tries to read the binding.
		const other = crypto.randomUUID();
		await f.expect("held", f.launch(undefined, undefined, other));
		process.kill(worker, "SIGTERM");
		await wait(t, () => !f.status().running);
		live = false;
		await f.expect("unavailable", f.launch(undefined, undefined, other));
		assert.ok(f.status().held);
		batch(f, "later");
		await second.stop();
		const third = await start(t, f);
		await f.expect("held");
		assert.equal(f.inputs().length, 1);
		assert.equal(f.journal().observed, 0);
		f.set("resolve");
		await third.stop();
		assert.equal(f.status().enabled, false);
		assert.equal(f.status().held, false);
	});

	test("Core keeps reviewing a put-away source exactly once through undo and restart", async (t) => {
		const f = await setup(t);
		batch(f, "later");
		f.answer("Restored");
		f.set("enable");
		const unavailable = "00000000-0000-4000-8000-000000000001";
		f.db
			.prepare(
				"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex',?,?,'Local')",
			)
			.run(unavailable, f.root, crypto.randomUUID());
		f.db.prepare("INSERT INTO links(rig,node) VALUES(?,1)").run(unavailable);
		const version = f.set("enable", unavailable);
		f.db.exec("UPDATE pages SET deleted=1");
		const first = await start(t, f);
		await wait(t, () => f.journal().published === f.turns.length, {
			timeout: 8000,
		});
		await first.stop();
		assert.deepEqual(f.inputs(), [ids(f)]);
		f.db.exec("UPDATE pages SET deleted=NULL");
		const second = await start(t, f);
		await wait(t, () => f.status(unavailable).failed);
		const state = f.status(unavailable);
		assert.equal(state.version, version);
		assert.equal(state.online, true);
		assert.equal(state.failed, true);
		const db = join(f.home, "pages.sqlite");
		const mode = statSync(db).mode & 0o777;
		chmodSync(db, 0);
		try {
			assert.ok(cli(f, "core", "status").pid);
			assert.ok(cli(f, "core", "journal", unavailable).error);
			assert.deepEqual(
				f.request("journalAuto", { action: "status", rig: unavailable }),
				{
					id: 1,
					error: true,
					outcome: "notDispatched",
				},
			);
		} finally {
			chmodSync(db, mode);
		}
		assert.equal(f.status(unavailable).failed, true);
		f.set("pause", unavailable);
		assert.equal(f.status(unavailable).failed, false);
		await second.stop();
		assert.deepEqual(f.inputs(), [ids(f)]);
	});

	test("Core periodically rediscovers a resumed journal and catches up after quiet progress", async (t) => {
		const f = await setup(t);
		batch(f, "quiet");
		f.answer(null);
		f.set("enable");
		const first = await start(t, f);
		await wait(t, () => f.journal().observed === f.turns.length, {
			timeout: 5000,
		});
		await first.stop();
		f.set("pause");
		const previous = ids(f);
		batch(f, "next");
		f.answer("Catch up");
		const second = await start(t, f);
		assert.equal(f.inputs().length, 1);
		f.set("enable");
		await wait(t, () => f.journal().published === f.turns.length, {
			timeout: 40000,
			interval: 200,
		});
		await second.stop();
		assert.deepEqual(f.inputs(), [previous, ids(f)]);
	});
}
