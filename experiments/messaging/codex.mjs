import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { client, home } from "./client.mjs";
import { attach, gate, run, screen, seen, until, url } from "./fixture.mjs";

mkdirSync(home);
writeFileSync(
	`${home}/config.toml`,
	`model_provider = "fixture"
model = "gpt-5"
check_for_update_on_startup = false
[model_providers.fixture]
name = "fixture"
base_url = "${url}/v1"
wire_api = "responses"
[projects."/fixture/work"]
trust_level = "trusted"
`,
);
const daemon = (cmd) => JSON.parse(run("codex", "app-server", "daemon", cmd));
let pid = daemon("start").pid;
console.log(daemon("version"));
const rig = crypto.randomUUID();
const creator = await client();
const threadId = (await creator.call("thread/start", { cwd: process.cwd() }))
	.thread.id;
console.log(threadId);
await creator.call("thread/name/set", { threadId, name: `rig-${rig}` });
await creator.call("thread/read", { threadId, includeTurns: true });
// Simulate the desktop connection and only the columns the CLI reads.
const db = new DatabaseSync("/fixture/pages.sqlite");
db.exec(`PRAGMA user_version=6;
 CREATE TABLE pages(id INTEGER PRIMARY KEY,title TEXT,deleted INTEGER);
 CREATE TABLE conversations(number INTEGER PRIMARY KEY,rig TEXT UNIQUE,page INTEGER,cwd TEXT,provider TEXT,root TEXT,session TEXT);
 INSERT INTO pages VALUES(1,'saved',NULL);`);
db.prepare("INSERT INTO conversations VALUES(1,?,1,?,'codex',?,?)").run(
	rig,
	process.cwd(),
	home,
	threadId,
);
async function external(op, input = "", id = crypto.randomUUID()) {
	const child = promisify(execFile)("node", ["/probe/rig.mjs", op, rig, id], {
		timeout: 8000,
	});
	child.child.stdin.end(input);
	const { stdout } = await child;
	console.log("rig", op, stdout.trim());
	return JSON.parse(stdout);
}
const standard = await client(false);
await assert.rejects(
	standard.call("thread/queue/add", {
		threadId,
		clientUserMessageId: crypto.randomUUID(),
		input: [{ type: "text", text: "RIGdisabled" }],
	}),
	/requires experimentalApi/,
);
assert.equal(
	(await standard.call("thread/read", { threadId, includeTurns: true })).thread
		.id,
	threadId,
);
standard.close();
creator.close();
let { call } = await client();
const read = async () => {
	const { thread } = await call("thread/read", {
		threadId,
		includeTurns: true,
	});
	assert.equal(thread.id, threadId);
	return thread;
};
const add = (text, clientUserMessageId = crypto.randomUUID()) =>
	call("thread/queue/add", {
		threadId,
		clientUserMessageId,
		input: [{ type: "text", text }],
	});
const cli = (text, ...args) =>
	console.log(
		run(
			"codex",
			"queue",
			"--remote",
			"unix://",
			"--thread",
			threadId,
			"--message",
			text,
			...args,
		),
	);
const answered = (text) =>
	until(
		async () =>
			(await read()).turns.some(
				(t) =>
					t.status === "completed" &&
					t.items.some((i) => i.text === `answer-${text}`),
			),
		text,
		5000,
	);
db.exec("UPDATE pages SET deleted=1");
await assert.rejects(external("send", "RIGdeleted"), /no linked Codex session/);
db.exec("UPDATE pages SET deleted=NULL; BEGIN EXCLUSIVE");
await assert.rejects(external("send", "RIGlocked"), /database is locked/);
db.exec("ROLLBACK; BEGIN IMMEDIATE; UPDATE pages SET title='editing'");
assert.equal((await external("status")).status.type, "idle");
const receipt = await external("send", "RIGidle");
db.exec("COMMIT");
await answered("RIGidle");
const idle = await external("read");
assert.equal(idle.turns[0].clientId, receipt.clientUserMessageId);
assert.equal(idle.turns[0].answer, "answer-RIGidle");
attach("codex", "--remote", "unix://", "resume", threadId);
const key = crypto.randomUUID();
try {
	await until(() => screen().includes("answer-RIGidle"), "attach", 5000);
	run("tmux", "send-keys", "draftonly");
	await until(() => screen().includes("draftonly"), "draft");
	cli("RIGhold");
	await until(() => seen.includes("RIGhold"), "busy");
	// Throw away the first receipt and look up the client key on another connection.
	await assert.rejects(external("drop", "RIGnext", key), {
		code: 75,
		stdout: "",
	});
	const busy = await external("status");
	assert.equal(busy.status.type, "active");
	assert.ok(busy.queue.some((q) => q.clientUserMessageId === key));
	const inFlight = await external("read");
	assert.equal(inFlight.turns.at(-1).status, "inProgress");
	assert.ok(!inFlight.turns.some((t) => t.clientId === key));
	const observer = await client();
	const queue = async () =>
		(await observer.call("thread/queue/list", { threadId })).data;
	const first = (await queue()).find((q) => q.clientUserMessageId === key);
	assert.ok(first);
	// Intentionally replay only in this fixture.
	const second = await add("RIGnext", key);
	assert.notEqual(second.queuedSubmission.id, first.id);
	cli("RIGcli");
	console.table((await queue()).map((q) => [q.id, q.clientUserMessageId]));
	assert.deepEqual(seen, ["RIGidle", "RIGhold"]);
	gate.resolve();
	await answered("RIGcli");
	await until(() => screen().includes("answer-RIGcli"), "visible");
	assert.ok(screen().includes("draftonly"));
} finally {
	console.log(screen());
}
run("tmux", "kill-server");
await external("send", "RIGnext", key);
await until(
	async () =>
		(await read()).turns.filter(
			(t) =>
				t.status === "completed" && t.items.some((i) => i.clientId === key),
		).length === 3,
	"replay",
);
assert.deepEqual(seen, [
	"RIGidle",
	"RIGhold",
	"RIGnext",
	"RIGnext",
	"RIGcli",
	"RIGnext",
]);
async function restart() {
	// Wait on a connected socket for evidence of daemon exit.
	const connection = connect(
		`${home}/app-server-control/app-server-control.sock`,
	);
	await once(connection, "connect");
	const closed = new Promise((resolve) => connection.on("close", resolve));
	connection.on("error", () => {});
	process.kill(pid, "SIGKILL");
	await closed;
	pid = daemon("start").pid;
	({ call } = await client());
	const cold = await read();
	console.table(
		cold.turns.map((t) => [t.status, t.items[0].clientId, t.items.at(-1).text]),
	);
	assert.equal(cold.status.type, "notLoaded");
	assert.equal(cold.turns.filter((t) => t.items[0].clientId === key).length, 3);
	assert.equal((await external("status")).status.type, "notLoaded");
	await assert.rejects(external("send", "RIGblocked"), /notLoaded/);
}
await restart();
cli("RIGcold");
console.log(
	await call("thread/queue/list", { threadId }),
	(await read()).status,
);
assert.equal((await read()).status.type, "notLoaded");
await call("thread/resume", { threadId });
await answered("RIGcold");
await restart();
const cold = await add("RIGsleep");
assert.equal((await read()).status.type, "notLoaded");
console.log("cold add", cold);
await restart();
assert.ok(
	(await external("status")).queue.some(
		(q) => q.id === cold.queuedSubmission.id,
	),
);
cli("RIGwake", "--resume");
await answered("RIGwake");
assert.deepEqual(seen.slice(6), ["RIGcold", "RIGsleep", "RIGwake"]);
console.log("PASS", seen);
process.exit();
