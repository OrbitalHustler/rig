import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { client, home } from "../messaging/client.mjs";
import { gate, run, seen, until, url } from "../messaging/fixture.mjs";

const cwd = "/fixture/nodes/1";
mkdirSync(cwd, { recursive: true });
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
[projects."${cwd}"]
trust_level = "trusted"
`,
);
const daemon = (cmd) => JSON.parse(run("codex", "app-server", "daemon", cmd));
daemon("start");
console.log(daemon("version"));
const db = new DatabaseSync("/fixture/pages.sqlite");
db.exec(`PRAGMA user_version=6;
CREATE TABLE pages(id INTEGER PRIMARY KEY,title TEXT,deleted INTEGER);
CREATE TABLE conversations(number INTEGER PRIMARY KEY,rig TEXT UNIQUE,page INTEGER,cwd TEXT,provider TEXT,root TEXT,session TEXT,account TEXT,nonce TEXT,pin TEXT);
INSERT INTO pages VALUES(1,'saved',NULL);`);

// Tap notifications without changing the shared client's RPC handling.
async function observe() {
	const events = [];
	const closed = Promise.withResolvers();
	const original = globalThis.WebSocket;
	try {
		globalThis.WebSocket = class extends original {
			constructor(...args) {
				super(...args);
				this.addEventListener("close", closed.resolve);
				this.addEventListener("message", ({ data }) => {
					const { method, params } = JSON.parse(data);
					if (method) events.push([method, params?.threadId, params?.turn?.id]);
				});
			}
		};
		return { ...(await client()), events, closed: closed.promise };
	} finally {
		globalThis.WebSocket = original;
	}
}
const creator = await observe();
async function create() {
	const id = crypto.randomUUID();
	const { thread } = await creator.call("thread/start", { cwd });
	const threadId = thread.id;
	await creator.call("thread/name/set", { threadId, name: `rig-${id}` });
	await creator.call("thread/read", { threadId, includeTurns: true });
	db.prepare(
		"INSERT INTO conversations(rig,page,cwd,provider,root,session) VALUES(?,1,?,'codex',?,?)",
	).run(id, cwd, home, threadId);
	return { id, threadId };
}
const worker = await create();
const coordinator = await create();
assert.notEqual(worker.threadId, coordinator.threadId);
async function cli(link, op, key, text) {
	const args = ["conversation", op, link.id, "--profile", "/fixture"];
	if (key) args.push("--client-id", key);
	const child = promisify(execFile)("/rig", args, { timeout: 8000 });
	child.child.stdin.end(text);
	const result = JSON.parse((await child).stdout);
	assert.equal(result.threadId, link.threadId);
	if (key) {
		assert.equal(result.clientId, key);
		assert.equal(result.delivery, "queued");
	}
	return result;
}
const snapshot = (observer) =>
	observer.call("thread/read", {
		threadId: worker.threadId,
		includeTurns: true,
	});
const completedEvents = (observer) =>
	observer.events
		.filter(([name, id]) => name === "turn/completed" && id === worker.threadId)
		.map(([, , turn]) => turn);
const request = crypto.randomUUID();
const wake = crypto.randomUUID();
function matching(turns, key) {
	const matches = turns.filter((t) =>
		t.messages.some((m) => m.role === "user" && m.clientId === key),
	);
	if (
		matches.length !== 1 ||
		matches[0].messages.filter((m) => m.role === "user").length !== 1
	)
		return;
	return matches[0];
}
async function finished(link, key) {
	return until(async () => {
		const turn = matching((await cli(link, "read")).turns, key);
		return turn?.status === "completed" && turn;
	}, key);
}

// One file per dependency, separate from the read-only profile. Never clear
// the claim on failure. Even a crash before send can need manual resolution.
let attempts = 0;
async function check() {
	const turn = matching((await cli(worker, "read")).turns, request);
	if (turn?.status !== "completed") return "waiting";
	const record = { worker, request, turn: turn.id, coordinator, wake };
	try {
		writeFileSync(`/fixture/${worker.id}-${request}`, JSON.stringify(record), {
			flag: "wx",
		});
	} catch (error) {
		if (error.code === "EEXIST") return "claimed";
		throw error;
	}
	attempts++;
	const input = `RIGwake worker ${worker.id} request ${request} completed turn ${turn.id}`;
	if (process.argv[2] === "drop") {
		const child = promisify(execFile)(
			"node",
			["/messaging/rig.mjs", "drop", coordinator.id, wake],
			{ timeout: 8000 },
		);
		child.child.stdin.end(input);
		await assert.rejects(child, { code: 75, stdout: "" });
		return "uncertain";
	}
	return (await cli(coordinator, "send", wake, input)).delivery;
}

const passive = await observe();
await snapshot(passive);
const other = crypto.randomUUID();
await cli(worker, "send", other, "RIGother");
const before = await finished(worker, other);
await until(
	() => completedEvents(creator).includes(before.id),
	"creator completion",
);
await snapshot(passive);
assert.deepEqual(completedEvents(passive), []);
const notices = passive.events
	.filter(([, id]) => id === worker.threadId)
	.map(([method]) => method);
assert.ok(notices.includes("thread/status/changed"));
console.log("creator completed", before.id, "passive", notices);
assert.equal(await check(), "waiting");
passive.close();
await passive.closed;

const held = crypto.randomUUID();
await cli(coordinator, "send", held, "RIGhold");
await until(() => seen.includes("RIGhold"), "busy coordinator");
await cli(worker, "send", request, "RIGtask");
// In normal mode start checking immediately. In drop mode miss the
// entire turn and only check after reconnecting behind a later turn.
const live = process.argv[2] === "normal";
const early = live
	? await until(async () => {
			const outcome = await check();
			return outcome !== "waiting" && outcome;
		}, "live completion")
	: undefined;
const target = await finished(worker, request);
assert.equal(target.answered, false);
const newer = crypto.randomUUID();
await cli(worker, "send", newer, "RIGlater");
await finished(worker, newer);
const reconnect = await observe();
const { thread } = await snapshot(reconnect);
assert.ok(
	thread.turns.some((t) => t.id === target.id && t.status === "completed"),
);
assert.notEqual(thread.turns.at(-1).id, target.id);
assert.deepEqual(completedEvents(reconnect), []);
console.log(
	"reconnect replay",
	completedEvents(reconnect),
	"history",
	request,
	target.id,
	"answered",
	target.answered,
);
assert.equal(matching([target, target], request), undefined);
assert.equal(
	matching(
		[{ ...target, messages: [...target.messages, ...before.messages] }],
		request,
	),
	undefined,
);

const result = early ?? (await check());
assert.equal(result, process.argv[2] === "drop" ? "uncertain" : "queued");
assert.equal(await check(), "claimed");
const busy = await cli(coordinator, "status");
assert.equal(busy.status.type, "active");
assert.deepEqual(
	busy.queue.map((q) => q.clientId),
	[wake],
);
assert.deepEqual(seen, ["RIGother", "RIGhold", "RIGtask", "RIGlater"]);
console.log(result, "pending", wake, "while active");
gate.resolve();
const resumed = await finished(coordinator, wake);
assert.equal(await check(), "claimed");
const history = await cli(coordinator, "read");
assert.deepEqual(
	history.turns.map((t) => [t.messages[0].clientId, t.status]),
	[
		[held, "completed"],
		[wake, "completed"],
	],
);
assert.ok(resumed.messages[0].texts[0].includes(request));
assert.equal(attempts, 1);
assert.deepEqual((await cli(coordinator, "status")).queue, []);
assert.deepEqual(seen, [
	"RIGother",
	"RIGhold",
	"RIGtask",
	"RIGlater",
	"RIGwake",
]);
console.log("PASS", result, "attempts", attempts, seen);
process.exit();
