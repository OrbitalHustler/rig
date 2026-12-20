import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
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

const creator = await client();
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
async function finished(link, key) {
	return until(
		async () =>
			(await cli(link, "read")).turns.find(
				(t) => t.status === "completed" && t.messages[0]?.clientId === key,
			),
		key,
	);
}
function wake(task, dest = coordinator, seconds = 10, source = worker) {
	const args = [
		"wake",
		source.id,
		"--client-id",
		task,
		"--coordinator",
		dest.id,
		"--profile",
		"/fixture",
		"--timeout",
		String(seconds),
	];
	return promisify(execFile)("/rig", args, { timeout: 15000 }).then(
		({ stdout }) => ({ code: 0, ...JSON.parse(stdout) }),
		({ code, stdout }) => ({ code, ...JSON.parse(stdout) }),
	);
}
const path = (task, source = worker) =>
	`/fixture/.wake-${source.id}-${task}.json`;

// Intercept the private socket to count adds and lose a real daemon receipt.
const { ws: Socket, wsServer: Server } = createRequire(import.meta.url)(
	"playwright-core/lib/utilsBundle",
);
const socket = `${home}/app-server-control/app-server-control.sock`;
renameSync(socket, `${socket}.real`);
const http = createServer();
const server = new Server({ server: http });
let drop = false;
let slow = false;
let reads = 0;
let intercept = false;
const captured = Promise.withResolvers();
const release = Promise.withResolvers();
const adds = [];
server.on("connection", (client) => {
	const upstream = new Socket(`ws+unix://${socket}.real:/`);
	client.on("close", () => upstream.terminate());
	client.on("message", async (bytes) => {
		const request = JSON.parse(bytes);
		if (request.method === "thread/read" && request.params.includeTurns)
			reads++;
		if (request.method === "thread/queue/add") {
			if (drop) {
				const saved = JSON.parse(readFileSync(path(lost)));
				assert.equal(saved.clientId, request.params.clientUserMessageId);
				assert.equal(saved.coordinator, coordinator.id);
			}
			adds.push(request.params);
		}
		if (upstream.readyState === Socket.CONNECTING) await once(upstream, "open");
		upstream.send(bytes.toString());
	});
	upstream.on("message", async (bytes) => {
		if (intercept && JSON.parse(bytes).result?.thread?.turns?.length) {
			intercept = false;
			captured.resolve();
			await release.promise;
		}
		if (slow && JSON.parse(bytes).result?.thread?.turns?.length)
			await delay(1100);
		if (drop && JSON.parse(bytes).result?.queuedSubmission)
			return client.terminate();
		client.send(bytes.toString());
	});
});
http.listen(socket);
await once(http, "listening");
const key = () => crypto.randomUUID();
const task = key();
assert.equal((await wake(task, worker)).error, "Self wake");
assert.equal((await wake(task, coordinator, 1)).error, "timeout");
assert.ok(!existsSync(path(task)));

const busy = await create();
const held = key(),
	earlier = key(),
	duplicate = key();
await cli(busy, "send", held, "RIGhold");
await until(
	() => seen.filter((m) => m === "RIGhold").length === 1,
	"busy coordinator",
);
for (const id of [earlier, duplicate]) {
	await cli(worker, "send", id, "RIGearly");
	await finished(worker, id);
}
const queued = await wake(earlier, busy);
assert.equal(queued.delivery, "queued");
assert.equal((await wake(earlier)).error, "claimed");
const active = await cli(busy, "status");
assert.equal(active.status.type, "active");
assert.deepEqual(
	active.queue.map((q) => q.clientId),
	[queued.clientId],
);

// A separate observer catches the live task while its coordinator is idle.
await cli(worker, "send", task, "RIGhold");
await until(
	() => seen.filter((m) => m === "RIGhold").length === 2,
	"worker active",
);
await cli(worker, "send", duplicate, "RIGduplicate");
assert.equal((await wake(duplicate)).error, "ambiguous");
const attempts = adds.length;
// Hold the first history result while a pending duplicate moves into history.
intercept = true;
const crossing = wake(duplicate);
await captured.promise;
const before = reads;
const live = wake(task);
await until(() => reads >= before + 2, "two checks while worker active");
assert.equal(adds.length, attempts);
assert.equal((await cli(coordinator, "status")).status.type, "idle");
// Interruption can leave later submissions queued. Keep its thread independent.
const cancelled = await create();
const interrupted = key();
await cli(cancelled, "send", interrupted, "RIGhold");
await until(
	() => seen.filter((m) => m === "RIGhold").length >= 3,
	"interruptible task",
);
const turnId = (await cli(cancelled, "read")).turns.at(-1).id;
await creator.call("turn/interrupt", { threadId: cancelled.threadId, turnId });
await until(
	async () =>
		(await cli(cancelled, "read")).turns.at(-1).status === "interrupted",
	"interrupted",
);
assert.equal(
	(await wake(interrupted, coordinator, 10, cancelled)).error,
	"interrupted",
);
assert.ok(!existsSync(path(interrupted, cancelled)));
const repeated = await create();
const activeKey = key();
await cli(repeated, "send", activeKey, "RIGhold");
await until(
	async () =>
		(await cli(repeated, "read")).turns.at(-1)?.status === "inProgress",
	"active task",
);
await cli(repeated, "send", activeKey, "RIGrepeat");
assert.equal(
	(await wake(activeKey, coordinator, 2, repeated)).error,
	"ambiguous",
);
assert.ok(!existsSync(path(activeKey, repeated)));
gate.resolve();
await until(() => seen.includes("RIGduplicate"), "duplicate dequeued");
release.resolve();
assert.equal((await crossing).error, "ambiguous");
assert.ok(!existsSync(path(duplicate)));
const idle = await live;
assert.equal(idle.delivery, "queued");
assert.equal(idle.code, 0);
const message = await finished(coordinator, idle.clientId);
assert.deepEqual(message.messages[0].texts, [
	`RIGwake worker ${worker.id} request ${task} completed turn ${(await finished(worker, task)).id}`,
]);
assert.equal((await wake(task)).error, "claimed");
await finished(busy, queued.clientId);
assert.deepEqual(
	(await cli(busy, "read")).turns.map((t) => t.messages[0].clientId),
	[held, queued.clientId],
);
assert.equal((await wake(duplicate)).error, "ambiguous");
console.log(
	"PASS busy queue, pending duplicate, external watcher and idle coordinator",
);

const race = key(),
	lost = key(),
	cold = key();
for (const id of [race, lost, cold]) {
	await cli(worker, "send", id, "RIGtask");
	await finished(worker, id);
}
const count = adds.length;
slow = true;
assert.equal((await wake(race, coordinator, 1)).error, "timeout");
slow = false;
assert.ok(!existsSync(path(race)));
assert.equal(adds.length, count);
console.log("PASS interrupted task and late history");
const results = await Promise.all([wake(race), wake(race)]);
assert.deepEqual(results.map((r) => r.code).sort(), [0, 1]);
assert.equal(results.find((r) => r.code === 1).error, "claimed");
await finished(coordinator, results.find((r) => r.code === 0).clientId);
assert.equal(adds.length, count + 1);

drop = true;
const uncertain = await wake(lost);
drop = false;
assert.equal(uncertain.code, 2);
assert.equal(uncertain.delivery, "uncertain");
const saved = JSON.parse(readFileSync(path(lost)));
assert.equal(saved.clientId, uncertain.clientId);
assert.equal(saved.coordinator, coordinator.id);
await finished(coordinator, saved.clientId);
assert.equal((await wake(lost)).error, "claimed");
assert.equal(adds.length, count + 2);
assert.equal(seen.filter((m) => m === "RIGwake").length, 4);
console.log("PASS older completion, race and lost receipt");

await new Promise((resolve) => http.close(resolve));
renameSync(`${socket}.real`, socket);
creator.close();
daemon("stop");
daemon("start");
assert.equal((await wake(key())).error, "Worker notLoaded");
assert.equal((await wake(cold)).error, "Coordinator notLoaded");
assert.ok(!existsSync(path(cold)));
console.log("PASS unloaded worker and coordinator");
process.exit();
