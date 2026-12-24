import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	watch,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { serve } from "./fixture-core.mjs";
import { coreScenarios } from "./journal-core.mjs";

const electron = resolve("node_modules/electron/dist/electron");
const pages = resolve("target/debug/rig-core");

async function setup(t) {
	const home = mkdtempSync(join(tmpdir(), "jr-"));
	const root = join(home, ".codex");
	const control = join(root, "app-server-control");
	const cwd = join(home, "nodes/1");
	const bin = join(home, ".local/bin");
	const rig = crypto.randomUUID(),
		threadId = crypto.randomUUID();
	for (const dir of [control, cwd, bin, join(root, "sessions")])
		mkdirSync(dir, { recursive: true });
	const path = join(
		root,
		"sessions",
		`rollout-2026-01-02T03-04-05-${threadId}.jsonl`,
	);
	writeFileSync(path, "saved");
	const calls = join(root, "calls");
	writeFileSync(calls, "");
	copyFileSync("tests/keeper/fixture.cjs", join(bin, "codex"));
	chmodSync(join(bin, "codex"), 0o700);
	const file = join(home, "pages.sqlite");
	function request(op, fields, binary = pages) {
		const input = `${JSON.stringify({ id: 1, op, ...fields })}\n`;
		return JSON.parse(
			execFileSync(binary, ["bridge", file], {
				env: {},
				input,
				stdio: ["pipe", "pipe", "pipe"],
			}),
		);
	}
	function store(op, fields) {
		const reply = request(op, fields);
		assert.ok(!reply.error);
		return reply.value;
	}
	let owner = serve(home);
	execFileSync("target/debug/rig", ["page", "create", "--profile", home], {
		env: { HOME: home },
		input: "",
	});
	const db = new DatabaseSync(file);
	db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex',?,?,'Local')",
	).run(rig, root, threadId);
	db.prepare("INSERT INTO links(rig,node) VALUES(?,1)").run(rig);
	const http = createServer();
	const { wsServer: Server } = createRequire(import.meta.url)(
		"playwright-core/lib/utilsBundle",
	);
	const server = new Server({ server: http });
	const turns = [{ id: "a", status: "completed", completedAt: 1700000000 }];
	const fetched = [];
	server.on("connection", (socket) =>
		socket.on("message", (bytes) => {
			const { id, method, params } = JSON.parse(bytes);
			const reply = (result) => socket.send(JSON.stringify({ id, result }));
			if (method === "initialize") return reply({ codexHome: root });
			if (method === "initialized") return;
			if (method === "thread/read" && params.threadId !== threadId)
				return socket.send(
					JSON.stringify({
						id,
						error: { code: -32000, message: "Thread unavailable" },
					}),
				);
			assert.equal(params.threadId, threadId);
			if (method === "thread/read")
				return reply({
					thread: {
						id: threadId,
						sessionId: threadId,
						cwd,
						path,
						ephemeral: false,
						status: { type: "idle" },
						turns: [],
					},
				});
			if (method === "thread/goal/get") return reply({ goal: null });
			if (method === "thread/turns/list")
				return reply({
					data: params.itemsView === "summary" ? turns.slice(-1) : turns,
					itemsRevision: "same",
					nextCursor: null,
				});
			assert.equal(method, "thread/items/list");
			fetched.push(params.turnId);
			reply({
				data: [
					{
						turnId: params.turnId,
						item: {
							id: "message",
							type: "agentMessage",
							phase: "final_answer",
							text: "Decision",
						},
					},
				],
				nextCursor: null,
			});
		}),
	);
	t.after(async () => {
		await owner.stop();
		for (const socket of server.clients) socket.terminate();
		server.close();
		http.close();
		db.close();
		rmSync(home, { force: true, recursive: true });
	});
	http.listen(join(control, "app-server-control.sock"));
	await once(http, "listening");
	const status = (target = rig) =>
		store("journalAuto", { rig: target, action: "status" });
	const set = (mode, target = rig) => {
		const { version, attempt } = status(target);
		return store("journalAuto", {
			rig: target,
			action: "set",
			mode,
			version,
			attempt,
		}).version;
	};
	const launch = (
		versions = [status().version],
		script = resolve("desktop/journal-review.cjs"),
		target = rig,
	) =>
		promisify(execFile)(electron, [script, home, target, ...versions], {
			cwd: home,
			env: { HOME: home, ELECTRON_RUN_AS_NODE: "1" },
			timeout: 15000,
			killSignal: "SIGKILL",
			maxBuffer: 1024,
		});
	async function expect(outcome, task = launch()) {
		const result = await task.catch((error) => {
			assert.equal(outcome, "unavailable", error.message);
			assert.equal(error.code, 1);
			return error;
		});
		assert.equal(task.child.exitCode, outcome === "unavailable" ? 1 : 0);
		assert.equal(result.stdout, `${JSON.stringify({ outcome })}\n`);
	}
	return {
		disconnect() {
			for (const socket of server.clients) socket.terminate();
		},
		stopFixture: () => owner.stop(),
		startFixture: () => {
			owner = serve(home);
		},
		home,
		threadId,
		request,
		store,
		rig,
		root,
		db,
		turns,
		fetched,
		status,
		set,
		launch,
		expect,
		calls,
		journal: () => store("journal", { rig }),
		answer: (entry) =>
			writeFileSync(join(root, "answer"), JSON.stringify(entry)),
		inputs: () =>
			readFileSync(calls, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line).map((t) => t.id)),
	};
}

test("packaged one-shot uses real history, claim, keeper and SQLite publication", async (t) => {
	const f = await setup(t);
	f.answer(null);
	await f.expect("refused", f.launch([crypto.randomUUID()]));
	const old = f.set("enable");
	await f.expect("refused", f.launch([]));
	await f.expect("refused", f.launch([old, "manual"]));
	f.set("pause");
	await f.expect("refused");
	f.set("enable");
	await f.expect("refused", f.launch([old]));
	assert.deepEqual(f.inputs(), []);
	await f.expect("quiet");
	assert.equal(f.journal().observed, 1);
	assert.equal(f.journal().published, 0);
	await f.expect("current");
	f.turns.push({ ...f.turns[0], id: "b" });
	f.answer("## Decision");
	await f.expect("published");
	await f.expect("current");
	const saved = f.journal();
	assert.equal(saved.published, 2);
	assert.deepEqual(
		saved.entries.map((e) => [e.firstTurnId, e.lastTurnId, e.body]),
		[
			["a", "a", null],
			["a", "b", "## Decision"],
		],
	);
	assert.equal(f.status().held, false);
	// Duplicate IDs must fail in the provider reader before keeper admission.
	f.turns.push({ ...f.turns[0] });
	await f.expect("unavailable");
	assert.deepEqual(f.inputs(), [["a"], ["a", "b"]]);
	f.turns.at(-1).id = "c";
	f.answer(" ");
	await f.expect("unavailable");
	assert.equal(f.status().held, true);
	assert.equal(f.journal().published, 2);
});

test("TERM during keeper leaves a durable hold and blocks overlapping or later work", async (t) => {
	const f = await setup(t);
	f.set("enable");
	f.answer("block");
	const watcher = watch(f.calls);
	t.after(() => watcher.close());
	const dispatched = once(watcher, "change", {
		signal: AbortSignal.timeout(8000),
	});
	const task = f.launch();
	const done = f.expect("unavailable", task);
	await dispatched;
	const pid = task.child.pid;
	const keeper = Number(
		readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim(),
	);
	assert.ok(keeper > 0);
	assert.equal(f.status().held, true);
	await f.expect("held");
	task.child.kill("SIGTERM");
	await done;
	assert.throws(() => process.kill(keeper, 0), { code: "ESRCH" });
	f.turns.push({ ...f.turns[0], id: "b" });
	await f.expect("held");
	assert.equal(f.journal().observed, 0);
	assert.deepEqual(f.inputs(), [["a"]]);
});

// Interpose only at storage process boundaries, in a disposable release layout.
// Stop just after the real claim or just before sending the commit to SQLite.
async function pauseStorage(t, f, phase) {
	const desktop = join(f.home, "desktop");
	const bin = join(f.home, "target/debug");
	mkdirSync(desktop);
	mkdirSync(bin, { recursive: true });
	for (const name of ["journal-review", "journal", "journal-keeper", "profile"])
		copyFileSync(`desktop/${name}.cjs`, join(desktop, `${name}.cjs`));
	symlinkSync(resolve("target/debug/rig"), join(bin, "rig"));
	const pidFile = join(f.home, "stopped");
	writeFileSync(
		join(bin, "rig-core"),
		`#!/usr/bin/node
const fs = process.getBuiltinModule("fs");
const input = fs.readFileSync(0);
const request = JSON.parse(input);
const phase = ${JSON.stringify(phase)};
function stop() {
	fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
	process.kill(process.pid, "SIGSTOP");
}
if (request.op === "journalCommit" && phase !== "lost") stop();
const output = process.getBuiltinModule("child_process").execFileSync(${JSON.stringify(pages)}, process.argv.slice(2), {input});
if (request.action === "claim" && phase === "claim") stop();
if (request.op === "journalCommit" && phase === "lost") stop();
process.stdout.write(output);
`,
		{ mode: 0o700 },
	);
	const task = f.launch(undefined, join(desktop, "journal-review.cjs"));
	let pid;
	await t.waitFor(
		() => {
			pid = Number(readFileSync(pidFile));
			return readFileSync(`/proc/${pid}/status`, "utf8").includes(
				"T (stopped)",
			);
		},
		{ timeout: 5000 },
	);
	return { task, pid };
}

for (const phase of ["claim", "commit", "lost", "resolve", "timeout"]) {
	test(`one-shot storage boundary during ${phase}`, async (t) => {
		const f = await setup(t);
		f.set("enable");
		f.answer("Saved");
		const { task, pid } = await pauseStorage(t, f, phase);
		const worker = task.child;
		if (phase === "lost") {
			assert.equal(f.journal().published, 1);
			process.kill(pid, "SIGKILL");
		} else if (phase === "claim") worker.kill("SIGTERM");
		else if (phase !== "timeout") {
			if (phase === "resolve") {
				assert.equal(f.status().running, true);
				assert.throws(() => f.set("resolve"));
			}
			if (phase === "commit") worker.kill("SIGTERM");
			process.kill(pid, "SIGCONT");
		}
		await f.expect(
			phase === "commit" || phase === "resolve" ? "published" : "unavailable",
			task,
		);
		assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
		const committed =
			phase === "commit" || phase === "lost" || phase === "resolve";
		assert.equal(f.journal().observed, committed ? 1 : 0);
		await f.expect(committed ? "current" : "held");
		assert.deepEqual(f.inputs(), phase === "claim" ? [] : [["a"]]);
	});
}

coreScenarios(setup);

test("fresh one-shots defer without reads or claims until five new completions", async (t) => {
	const f = await setup(t);
	f.set("enable");
	f.answer(null);
	f.turns.length = 0;
	await f.expect("current");
	for (const id of ["a", "b", "c", "d"])
		f.turns.push({ id, status: "completed" });
	await f.expect("deferred");
	await f.expect("deferred");
	assert.deepEqual(f.fetched, []);
	assert.equal(f.status().held, false);
	assert.equal(f.journal().observed, 0);
	assert.deepEqual(f.inputs(), []);
	f.turns.push(
		{ id: "e", status: "completed" },
		{ id: "f", status: "inProgress" },
	);
	f.turns[1].status = "interrupted";
	await f.expect("incomplete");
	f.turns[1].status = "completed";
	await f.expect("quiet");
	await f.expect("current");
	assert.equal(f.journal().observed, 5);
	f.turns[5].status = "completed";
	await f.expect("deferred");
	assert.deepEqual(f.inputs(), [["a", "b", "c", "d", "e"]]);
});
