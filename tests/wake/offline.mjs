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
import { gate, restart, run, seen, until, url } from "../messaging/fixture.mjs";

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
function wake(
	task,
	dest = coordinator,
	seconds = 20,
	source = worker,
	binary = "/rig",
) {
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
	return invoke(args, binary);
}
function inspect(task) {
	return JSON.parse(
		run("/rig", "wake", "list", "--profile", "/fixture"),
	).waits.find((w) => w.task === task);
}
function recover(task, source = worker) {
	return invoke([
		"wake",
		"reconcile",
		source.id,
		"--client-id",
		task,
		"--profile",
		"/fixture",
	]);
}
function invoke(args, binary = "/rig") {
	const child = promisify(execFile)(binary, args, { timeout: 30000 });
	const result = child.then(
		({ stdout }) => ({ code: 0, ...JSON.parse(stdout) }),
		({ code, stdout, signal }) =>
			signal ? { signal } : { code, ...JSON.parse(stdout) },
	);
	return Object.assign(result, { child: child.child });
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
let failures = 0;
let drop = false;
let blockAdd;
const blocked = Promise.withResolvers();
let slow = false;
let targetMode;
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
		if (request.method === "thread/read" && request.params.includeTurns) {
			reads++;
			if (failures > 0) {
				failures--;
				return client.terminate();
			}
		}
		if (request.method === "thread/queue/add") {
			if (drop) {
				const saved = JSON.parse(readFileSync(path(lost)));
				assert.equal(saved.clientId, request.params.clientUserMessageId);
				assert.equal(saved.coordinator, coordinator.id);
			}
			adds.push(request.params);
			if (blockAdd) {
				blocked.resolve();
				return;
			}
		}
		if (upstream.readyState === Socket.CONNECTING) await once(upstream, "open");
		upstream.send(bytes.toString());
	});
	upstream.on("message", async (bytes) => {
		const reply = JSON.parse(bytes);
		if (reply.result?.thread?.id === coordinator.threadId) {
			if (targetMode === "slow") await delay(1100);
			if (targetMode === "disabled") {
				reply.result.thread.canAcceptDirectInput = false;
				return client.send(JSON.stringify(reply));
			}
		}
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
const expired = key();
assert.equal((await wake(expired, coordinator, 1)).error, "timeout");
const original = inspect(expired);
assert.equal((await wake(expired)).error, "timeout");
assert.deepEqual(inspect(expired), original);
assert.ok(!existsSync(path(expired)));

const busy = await create();
const held = key(),
	earlier = key(),
	duplicate = key(),
	moving = key();
await cli(busy, "send", held, "RIGhold");
await until(
	() => seen.filter((m) => m === "RIGhold").length === 1,
	"busy coordinator",
);
for (const id of [earlier, duplicate, moving]) {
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
const sleeping = await create(),
	suspended = key();
await cli(sleeping, "send", suspended, "RIGrestart");
await until(() => seen.includes("RIGrestart"), "second active worker");
failures = 2;
const live = wake(task),
	stopped = wake(suspended, coordinator, 30, sleeping);
await until(
	() =>
		failures === 0 &&
		[task, suspended].every((k) => inspect(k)?.reason === "unavailable"),
	"two failed observations",
);
const activeTurn = (await cli(worker, "read")).turns.at(-1);
assert.equal(activeTurn.messages[0].clientId, task);
assert.equal(activeTurn.status, "inProgress");
console.log("confirmed exact task active after two dropped reads", failures);
await until(
	() => [task, suspended].every((k) => inspect(k)?.reason === "active"),
	"retry after outage",
);
const registered = inspect(suspended);
stopped.child.kill("SIGKILL");
assert.equal((await stopped).signal, "SIGKILL");
assert.equal(
	(await wake(suspended, busy, 10, sleeping)).error,
	"Coordinator changed",
);
assert.deepEqual(inspect(suspended), registered);
await cli(worker, "send", duplicate, "RIGduplicate");
assert.equal((await wake(duplicate)).error, "ambiguous");
await cli(worker, "send", moving, "RIGmoving");
const attempts = adds.length;
// Hold the first history result while a pending duplicate moves into history.
live.child.kill("SIGSTOP");
intercept = true;
const crossing = wake(moving);
await captured.promise;
live.child.kill("SIGCONT");
const before = reads;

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
await until(() => seen.includes("RIGmoving"), "duplicate dequeued");
release.resolve();
assert.equal((await crossing).error, "ambiguous");
assert.ok(!existsSync(path(moving)));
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

// No Rig process remains. Release the model and verify through Codex.
const readSleeping = async () =>
	(
		await creator.call("thread/read", {
			threadId: sleeping.threadId,
			includeTurns: true,
		})
	).thread.turns.at(-1);
assert.equal((await readSleeping()).status, "inProgress");
restart.resolve();
const done = await until(async () => {
	const turn = await readSleeping();
	return turn.status === "completed" && turn;
}, "completion while stopped");
assert.equal(
	done.items.find((i) => i.type === "userMessage").clientId,
	suspended,
);
const beforeRecovery = adds.length;
const rebind = db.prepare("UPDATE conversations SET session=? WHERE rig=?");
rebind.run(key(), coordinator.id);
assert.equal((await recover(suspended, sleeping)).state, "pending");
rebind.run(coordinator.threadId, coordinator.id);
targetMode = "disabled";
assert.equal((await recover(suspended, sleeping)).state, "pending");
assert.ok(!existsSync(path(suspended, sleeping)));
targetMode = undefined;
const recovered = await Promise.all([
	recover(suspended, sleeping),
	recover(suspended, sleeping),
]);
assert.deepEqual(recovered[0], recovered[1]);
assert.equal(recovered[0].delivery, "queued");
assert.deepEqual(await recover(suspended, sleeping), recovered[0]);
assert.equal(inspect(suspended).deadlineMs, registered.deadlineMs);
assert.equal(adds.length, beforeRecovery + 1);
await finished(coordinator, registered.clientId);
const notices = (await cli(coordinator, "read")).turns
	.flatMap((t) => t.messages)
	.filter((m) => m.clientId === registered.clientId);
assert.deepEqual(
	notices.map((m) => m.texts),
	[
		[
			`RIGwake worker ${sleeping.id} request ${suspended} completed turn ${done.id}`,
		],
	],
);
console.log(
	"PASS stopped watcher, rebind, input disabled, concurrent recovery",
	JSON.stringify(recovered[0]),
);
const race = key(),
	late = key(),
	finalLate = key(),
	lost = key(),
	cold = key();
for (const id of [race, late, finalLate, lost, cold]) {
	await cli(worker, "send", id, "RIGtask");
	await finished(worker, id);
}
const count = adds.length;
slow = true;
assert.equal((await wake(late, coordinator, 1)).error, "timeout");
slow = false;
assert.ok(!existsSync(path(late)));
targetMode = "slow";
assert.equal((await wake(finalLate, coordinator, 1)).error, "timeout");
targetMode = undefined;
assert.ok(!existsSync(path(finalLate)));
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
assert.equal(inspect(lost).state, "uncertain");
assert.equal((await recover(lost)).state, "observed");
assert.equal((await recover(lost)).state, "observed");
assert.equal((await wake(lost)).error, "claimed");
assert.equal(adds.length, count + 2);
assert.equal(seen.filter((m) => m === "RIGwake").length, 5);
console.log("PASS older completion, race and lost receipt");

// Kill the sender with a permanent claim but no visible coordinator input.
const gap = key();
await cli(worker, "send", gap, "RIGgap");
await finished(worker, gap);
blockAdd = true;
const crashed = wake(gap);
await blocked.promise;
crashed.child.kill("SIGKILL");
assert.equal((await crashed).signal, "SIGKILL");
blockAdd = false;
const attemptsAfterCrash = adds.length;
assert.equal(inspect(gap).state, "uncertain");
for (let i = 0; i < 2; i++)
	assert.equal((await recover(gap)).delivery, "uncertain");
assert.equal(adds.length, attemptsAfterCrash);
console.log("PASS crash before queue acceptance stays uncertain");

if (existsSync("/old")) {
	assert.equal(
		(await wake(race, coordinator, 10, worker, "/old")).error,
		"claimed",
	);
	const upgrade = key();
	await cli(worker, "send", upgrade, "RIGupgrade");
	await finished(worker, upgrade);
	const old = await wake(upgrade, coordinator, 10, worker, "/old");
	assert.equal(old.delivery, "queued");
	await finished(coordinator, old.clientId);
	assert.equal((await wake(upgrade)).error, "claimed");
	console.log("PASS old and new binaries honor both claim generations");
}
await new Promise((resolve) => http.close(resolve));
renameSync(`${socket}.real`, socket);
creator.close();
daemon("stop");
const missing = key();
const unloaded = wake(missing);
await until(() => inspect(missing)?.reason === "unavailable", "offline worker");
unloaded.child.kill("SIGKILL");
assert.equal((await unloaded).signal, "SIGKILL");
const offline = wake(cold);
await until(
	() => inspect(cold)?.reason === "unavailable",
	"offline registration",
);
offline.child.kill("SIGKILL");
assert.equal((await offline).signal, "SIGKILL");
daemon("start");
assert.equal((await recover(missing)).reason, "Worker notLoaded");
assert.equal((await recover(cold)).reason, "Coordinator unavailable");
assert.ok(!existsSync(path(cold)));
const resumed = await client();
await resumed.call("thread/resume", { threadId: coordinator.threadId });
const coldResult = await recover(cold);
assert.equal(coldResult.delivery, "queued");
await finished(coordinator, coldResult.clientId);
console.log(
	"PASS offline registration, unloaded history and coordinator recovery",
);
process.exit();
