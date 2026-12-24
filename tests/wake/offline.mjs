import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { client, home } from "../messaging/client.mjs";
import {
	background,
	gate,
	holds,
	restart,
	run,
	seen,
	until,
	url,
} from "../messaging/fixture.mjs";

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
const seeder = spawn("/rig-core", [
	"serve",
	"--profile",
	"/fixture",
	"--trial",
]);
const seeded = once(seeder, "exit");
await until(
	async () =>
		(await invoke(["core", "status", "--profile", "/fixture"])).pid ===
		seeder.pid,
	"empty profile",
);

const db = new DatabaseSync("/fixture/pages.sqlite");
db.exec(
	"INSERT INTO pages(id,token,title,position) VALUES(1,'one','saved',0);",
);
const creator = await client();
async function create() {
	const id = crypto.randomUUID();
	const { thread } = await creator.call("thread/start", { cwd });
	const threadId = thread.id;
	await creator.call("thread/name/set", { threadId, name: `rig-${id}` });
	await creator.call("thread/read", { threadId, includeTurns: true });
	db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,?,'codex',?,?,'')",
	).run(id, "nodes/1", home, threadId);
	db.prepare("INSERT INTO links(rig,node) VALUES(?,1)").run(id);
	return { id, threadId };
}
const worker = await create();
const coordinator = await create();
assert.notEqual(worker.threadId, coordinator.threadId);
let waitCli = "/rig";
async function cli(link, op, key, text) {
	const args = ["conversation", op, link.id, "--profile", "/fixture"];
	if (key) args.push("--client-id", key);
	const child = promisify(execFile)(waitCli, args, { timeout: 8000 });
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
function wake(task, dest = coordinator, seconds = 20, source = worker) {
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
	return invoke(args, waitCli);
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
let holdSweep = false;
let sweeping = Promise.withResolvers();
let resumeSweep = Promise.withResolvers();
server.on("connection", (client) => {
	const upstream = new Socket(`ws+unix://${socket}.real:/`);
	client.on("close", () => {
		// A killed observer can disconnect before the proxy has finished dialing.
		if (upstream.readyState === Socket.CONNECTING)
			upstream.once("open", () => upstream.terminate());
		else upstream.terminate();
	});
	client.on("message", async (bytes) => {
		const request = JSON.parse(bytes);
		if (request.method === "thread/read" && request.params.includeTurns) {
			reads++;
			if (holdSweep === true || holdSweep === request.params.threadId) {
				sweeping.resolve();
				await resumeSweep.promise;
			}
			if (failures > 0) {
				failures--;
				return client.terminate();
			}
		}
		if (request.method === "thread/queue/add") {
			if (drop) {
				const saved = JSON.parse(readFileSync(path(drop)));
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
// Only an external client can bypass Rig's single claim for this ID.
function externalDuplicate({ threadId }, clientUserMessageId, text) {
	return creator.call("thread/queue/add", {
		threadId,
		clientUserMessageId,
		input: [{ type: "text", text }],
	});
}
await externalDuplicate(worker, duplicate, "RIGduplicate");
const ambiguous = await wake(duplicate);
assert.equal(ambiguous.code, 1);
assert.equal(ambiguous.error, "ambiguous");
assert.equal(ambiguous.outcome, "notDispatched");
await externalDuplicate(worker, moving, "RIGmoving");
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
await externalDuplicate(repeated, activeKey, "RIGrepeat");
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

// Both sides have been put away since registration. The wait survives by ID.
db.exec("UPDATE pages SET deleted=1 WHERE id=1");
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
	"PASS put-away pair, stopped watcher, input disabled, concurrent recovery",
	JSON.stringify(recovered[0]),
);
db.exec("UPDATE pages SET deleted=NULL WHERE id=1");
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

drop = lost;
const uncertain = await wake(lost);
drop = false;
assert.equal(uncertain.code, 2);
assert.ok(uncertain.error);
assert.equal(uncertain.outcome, "unknown");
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
seeder.kill("SIGKILL");
assert.deepEqual(await seeded, [null, "SIGKILL"]);
const attemptsAfterCrash = adds.length;
assert.equal(inspect(gap).state, "uncertain");
for (let i = 0; i < 2; i++)
	assert.equal((await recover(gap)).delivery, "uncertain");
assert.equal(adds.length, attemptsAfterCrash);
console.log("PASS crash before queue acceptance stays uncertain");

// Disposable foreground fixture. Race two owners, reap the loser and restart on loss.
const status = (profile = "/fixture") =>
	invoke(["core", "status", "--profile", profile]);
assert.equal((await status()).code, 1);
async function raceOwners(profile = "/fixture") {
	const candidates = [
		invoke(["wake", "serve", "--profile", profile]),
		invoke(["serve", "--profile", `${profile}/.`], "/rig-core"),
	];
	const loser = await Promise.race(
		candidates.map(async (p) => ({ p, result: await p })),
	);
	assert.match(loser.result.error, /executor lock/);
	const winner = candidates.find((p) => p !== loser.p);
	const owner = await until(
		async () => (await status(profile)).pid,
		"core status",
	);
	assert.equal(owner, winner.child.pid);
	assert.equal(run("readlink", `/proc/${owner}/exe`), "/rig-core");
	return async () => {
		winner.child.kill("SIGKILL");
		assert.equal((await winner).signal, "SIGKILL");
	};
}
const bg = key();
const waitRequest = (args) => invoke(args, waitCli);
const probe = (profile = "/fixture", task = bg) =>
	waitRequest([
		"wake",
		"inspect",
		worker.id,
		"--client-id",
		task,
		"--profile",
		profile,
	]);
const submitArgs = (
	profile = "/fixture",
	task = bg,
	dest = coordinator,
	seconds = 60,
) => [
	"wake",
	"submit",
	worker.id,
	"--client-id",
	task,
	"--coordinator",
	dest.id,
	"--profile",
	profile,
	"--timeout",
	String(seconds),
];
const submit = (...args) => waitRequest(submitArgs(...args));
const stop = await raceOwners();
await cli(worker, "send", bg, "RIGbackground");
await until(() => seen.includes("RIGbackground"), "held background task");
const initialAdds = adds.length;
await until(async () => (await probe()).error === "Unknown wait", "ready");
failures = 1;
const registration = await submit();
assert.equal(registration.state, "pending");
assert.deepEqual((await status()).profile, registration.executor);
await until(async () => (await probe()).reason === "unavailable", "outage");
await until(async () => (await probe()).reason === "active", "outage recovery");
assert.equal((await submit("/fixture", bg, busy)).error, "Coordinator changed");
assert.equal(
	(await submit("/fixture", bg, coordinator, 1)).deadlineMs,
	registration.deadlineMs,
);

// Same Rig keys, separate managed directories and independent deadline.
const other = "/fixture/other";
mkdirSync(`${other}/nodes/1`, { recursive: true });
db.exec("VACUUM INTO '/fixture/other/pages.sqlite'");
const second = new DatabaseSync(`${other}/pages.sqlite`);
second
	.prepare("UPDATE conversations SET session=? WHERE rig=?")
	.run(key(), worker.id);
second
	.prepare("UPDATE conversations SET session=? WHERE rig=?")
	.run(key(), coordinator.id);
second.close();
const stopOther = await raceOwners(other);
await until(
	async () => (await probe(other)).error === "Unknown wait",
	"other ready",
);
const separate = await submit(other);
assert.equal(separate.state, "pending");
assert.notEqual(separate.clientId, registration.clientId);
assert.equal((await probe()).clientId, registration.clientId);
const connect = (identity) =>
	createConnection(`\0rig-wake-${identity.directory.join("-")}`);
const partial = connect(registration.executor);
partial.write("{");
assert.equal((await probe()).clientId, registration.clientId);
partial.destroy();
const wrong = connect(separate.executor);
wrong.end(JSON.stringify({ op: "status", profile: registration.executor }));
let result = "";
for await (const chunk of wrong) result += chunk;
assert.deepEqual(JSON.parse(result), { Err: "Wrong executor profile" });
await stopOther();

// Lose the CLI receipt after publication. Inspect before explicit replay.
const unconfirmed = key();
const disconnected = spawn(
	waitCli,
	submitArgs("/fixture", unconfirmed, coordinator, 2),
);
disconnected.stdout.destroy();
assert.deepEqual(await once(disconnected, "close"), [2, null]);
const persisted = await probe("/fixture", unconfirmed);
assert.equal(persisted.task, unconfirmed);
assert.equal(persisted.coordinator, coordinator.id);
const replay = await submit("/fixture", unconfirmed);
assert.equal(replay.clientId, persisted.clientId);
assert.equal(replay.deadlineMs, persisted.deadlineMs);
const manual = key();
const observer = wake(manual);
const first = await until(() => inspect(manual), "foreground registration");
observer.child.kill("SIGKILL");
await observer;
assert.equal(
	(await submit("/fixture", manual)).error,
	"Not registered with this executor",
);
assert.equal(inspect(manual).clientId, first.clientId);
assert.equal(inspect(manual).deadlineMs, first.deadlineMs);
const contest = key();
const foreground = wake(contest);
const submitted = await submit("/fixture", contest, coordinator, 2);
await until(() => inspect(contest), "publication race");
foreground.child.kill("SIGKILL");
await foreground;
assert.equal(Boolean(inspect(contest).executor), submitted.code === 0);
const overdue = key();
const short = await submit("/fixture", overdue, coordinator, 1);
await stop();
assert.equal((await probe()).code, 1);
await until(() => Date.now() >= short.deadlineMs, "deadline during downtime");
assert.equal(inspect(overdue).state, "pending");
// Fail accept during an in-flight provider read. The sweep must retain ownership.
holdSweep = true;
const draining = invoke(["wake", "serve", "--profile", "/fixture"]);
await sweeping.promise;
assert.equal((await status()).pid, draining.child.pid);
run("prlimit", "--pid", String(draining.child.pid), "--nofile=3:");
assert.equal((await probe()).code, 1);
assert.equal(spawnSync("flock", ["-n", "/fixture", "true"]).status, 1);
holdSweep = false;
resumeSweep.resolve();
const interruptedService = await draining;
assert.equal(interruptedService.code, 2);
assert.equal(interruptedService.outcome, "unknown");
assert.match(interruptedService.error, /Too many open files/);
background.resolve();
const completed = await finished(worker, bg);
assert.equal(adds.length, initialAdds);
const shutdown = await raceOwners();
const notice = await finished(coordinator, registration.clientId);
await until(
	async () => (await probe()).state === "queued",
	"recovery after owner gap",
);
assert.equal((await submit()).clientId, registration.clientId);
await until(() => inspect(overdue).error === "timeout", "expired on recovery");
assert.equal(inspect(overdue).deadlineMs, short.deadlineMs);
assert.ok(!existsSync(path(overdue)));

assert.deepEqual(notice.messages[0].texts, [
	`RIGwake worker ${worker.id} request ${bg} completed turn ${completed.id}`,
]);
await shutdown();
const finalStop = await raceOwners();
await until(async () => (await probe()).state === "queued", "saved receipt");
assert.equal(adds.length, initialAdds + 1);
await finalStop();
console.log(
	"PASS owner recovery, profile isolation, dropped reads and one notice",
);

// Keep the same pending wait across two selected releases.
const deploy = "/fixture/bin/rig-deploy";
const root = "/fixture/opt/rig";
run("python3", "/wake/releases.py");
let service;
async function ready(name) {
	waitCli = `${root}/releases/${name}/target/debug/rig`;
	run(deploy, "restore", name);
	service = execFile(`${root}/releases/${name}/target/debug/rig-core`, [
		"serve",
		"--profile",
		"/fixture",
	]);
	const pid = await until(async () => (await status()).pid, `executor ${name}`);
	assert.equal(service.pid, pid);
	assert.equal(
		run("readlink", `/proc/${pid}/exe`),
		`${root}/releases/${name}/target/debug/rig-core`,
	);
	assert.equal((await probe()).state, "queued");
}
await ready("A");
assert.equal(
	(
		await invoke(
			["conversation", "status", worker.id, "--profile", "/fixture"],
			"/rig",
		)
	).error,
	"Wrong peer executable",
);
const unresolved = key();
await cli(worker, "send", unresolved, "RIGreceipt");
await finished(worker, unresolved);
drop = unresolved;
const receipt = await submit("/fixture", unresolved);
await until(
	() => inspect(unresolved)?.state === "uncertain",
	"lost service receipt",
);
drop = false;
await finished(coordinator, receipt.clientId);

const independent = key();
const separateWorker = await create();
const watching = wake(independent, coordinator, 60, separateWorker);
await until(() => inspect(independent), "independent registration");
const ids = [receipt.clientId];
for (const name of ["B", "A"]) {
	const assignment = key();
	const marker = `RIGswitch${name.toLowerCase()}`;
	const finish = Promise.withResolvers();
	holds.set(marker, finish.promise);
	await cli(worker, "send", assignment, marker);
	await until(() => seen.includes(marker), marker);
	const wait = await submit("/fixture", assignment);
	assert.equal(wait.state, "pending");
	ids.push(wait.clientId);
	await until(
		() => inspect(assignment)?.reason === "active",
		"active assignment",
	);
	if (name === "B") {
		sweeping = Promise.withResolvers();
		resumeSweep = Promise.withResolvers();
		holdSweep = worker.threadId;
		await sweeping.promise;
	}
	const exited = once(service, "exit");
	service.kill("SIGTERM");
	if (name === "B") {
		await until(async () => (await probe()).code === 1, "draining");
		assert.equal(spawnSync("flock", ["-n", "/fixture", "true"]).status, 1);
		holdSweep = false;
		resumeSweep.resolve();
	}
	assert.deepEqual(await exited, [0, null]);
	assert.equal((await probe()).code, 1);
	finish.resolve();
	const turn = await finished(worker, assignment);
	assert.equal(inspect(assignment).state, "pending");
	// Give the storage-only Core even a *ready* wait in this private fixture.
	// A normal executor sweeps immediately and then every second.
	const trial = execFile("/rig-core", [
		"serve",
		"--profile",
		"/fixture",
		"--trial",
	]);
	try {
		await until(async () => (await status()).pid === trial.pid, "held Core");
		await delay(1200);
		assert.equal(inspect(assignment).state, "pending");
		assert.equal(inspect(unresolved).state, "uncertain");
	} finally {
		const stopped = once(trial, "exit");
		trial.kill("SIGTERM");
		assert.deepEqual(await stopped, [0, null]);
	}
	await ready(name);
	assert.equal(readFileSync(`${root}/active`, "utf8"), `${name}\n`);
	const delivered = await finished(coordinator, wait.clientId);
	assert.deepEqual(delivered.messages[0].texts, [
		`RIGwake worker ${worker.id} request ${assignment} completed turn ${turn.id}`,
	]);
	assert.equal(inspect(assignment).state, "queued");
	assert.equal(inspect(assignment).deadlineMs, wait.deadlineMs);
	assert.equal(inspect(unresolved).state, "uncertain");
}
await cli(separateWorker, "send", independent, "RIGindependent");
const direct = await watching;
assert.equal(direct.delivery, "queued");
await finished(coordinator, direct.clientId);
ids.push(direct.clientId);
const stoppedCleanly = once(service, "exit");
service.kill("SIGTERM");
assert.deepEqual(await stoppedCleanly, [0, null]);
{
	// Stop after the admitted delivery, even if a full sweep could run past
	// the service deadline. Both registered waits must survive the handoff.
	await ready("A");
	const drainTasks = [key(), key()];
	for (const task of drainTasks) {
		await cli(worker, "send", task, "RIGdrain");
		await finished(worker, task);
	}
	// Block the first read until both waits are registered. Restart to
	// guarantee both records are visible in the same directory enumeration.
	sweeping = Promise.withResolvers();
	resumeSweep = Promise.withResolvers();
	holdSweep = worker.threadId;
	for (const task of drainTasks) {
		const record = await submit("/fixture", task);
		assert.equal(record.state, "pending");
		ids.push(record.clientId);
	}
	await sweeping.promise;
	const beforeSweep = once(service, "exit");
	service.kill("SIGKILL");
	await beforeSweep;
	resumeSweep.resolve();
	sweeping = Promise.withResolvers();
	resumeSweep = Promise.withResolvers();
	await ready("A");
	await sweeping.promise;
	const duringDrain = once(service, "exit");
	service.kill("SIGTERM");
	await until(async () => (await probe()).code === 1, "stopped admitting");
	holdSweep = false;
	resumeSweep.resolve();
	assert.deepEqual(await duringDrain, [0, null]);
	assert.deepEqual(drainTasks.map((task) => inspect(task).state).sort(), [
		"pending",
		"queued",
	]);
	await ready("B");
	for (const task of drainTasks)
		await finished(coordinator, inspect(task).clientId);
	const stoppedAfterDrain = once(service, "exit");
	service.kill("SIGTERM");
	assert.deepEqual(await stoppedAfterDrain, [0, null]);
}
const history = (await cli(coordinator, "read")).turns.flatMap(
	(t) => t.messages,
);
for (const id of ids) {
	assert.equal(adds.filter((a) => a.clientUserMessageId === id).length, 1);
	assert.equal(history.filter((m) => m.clientId === id).length, 1);
}
console.log(
	"PASS upgrade, rollback, uncertain receipt and foreground delivery",
);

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
waitCli = "/rig";
const stopCold = await raceOwners();
const resumed = await client();
await resumed.call("thread/resume", { threadId: coordinator.threadId });
chmodSync("/fixture", 0o500);
try {
	const denied = await recover(cold);
	assert.equal(denied.code, 1, JSON.stringify(denied));
	assert.match(denied.error, /claim/i);
	assert.ok(!existsSync(path(cold)));
} finally {
	chmodSync("/fixture", 0o700);
}
const coldResult = await recover(cold);
assert.equal(coldResult.delivery, "queued");
await finished(coordinator, coldResult.clientId);
await stopCold();
console.log(
	"PASS offline registration, unloaded history and coordinator recovery",
);
process.exit();
