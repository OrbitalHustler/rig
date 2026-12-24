import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
	closeSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect } from "@playwright/test";
import { serve } from "../fixture-core.mjs";

assert.equal(process.cwd(), "/app");
assert.equal(process.env.HOME, "/fixture");
const profile = "/fixture/profile";
assert.equal(process.env.RIG_PROFILE_DIR, profile);
const root = "/fixture/.codex";
const socket = `${root}/app-server-control/app-server-control.sock`;
const worker = Promise.withResolvers();
const gate = Promise.withResolvers();
const seen = [];
const model = createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	const last = JSON.parse(body || "{}").input?.findLast(
		(m) => m.role === "user",
	);
	const marker = JSON.stringify(last ?? "").match(/RIG[a-z]+/)?.[0];
	if (!marker) return res.writeHead(404).end();
	seen.push(marker);
	if (marker === "RIGone") await worker.promise;
	if (marker === "RIGhold") await gate.promise;
	res.writeHead(200, { "Content-Type": "text/event-stream" });
	const item = {
		type: "message",
		id: `msg_${seen.length}`,
		role: "assistant",
		phase: "final_answer",
		content: [{ type: "output_text", text: `answer-${marker}` }],
	};
	const response = { id: `resp_${seen.length}` };
	for (const event of [
		{ type: "response.created", response },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: { ...response, status: "completed", output: [item] },
		},
	])
		res.write(`data: ${JSON.stringify(event)}\n\n`);
	res.end();
});
model.listen(0, "127.0.0.1");
await once(model, "listening");
mkdirSync(root);
writeFileSync(
	`${root}/config.toml`,
	`model_provider = "fixture"
model = "gpt-5"
check_for_update_on_startup = false
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${model.address().port}/v1"
wire_api = "responses"
[projects."/fixture/profile/conversations"]
trust_level = "trusted"
`,
);
function daemon(cmd) {
	return JSON.parse(
		execFileSync("codex", ["app-server", "daemon", cmd], { timeout: 12000 }),
	);
}
const { pid } = daemon("start");
console.log("Codex", daemon("version").appServerVersion);
const launchDesktop = () =>
	_electron.launch({
		executablePath: "/app/node_modules/electron/dist/electron",
		args: ["--ozone-platform=headless", "--disable-gpu", "desktop/main.cjs"],
		env: process.env,
		chromiumSandbox: true,
		timeout: 10000,
	});
const owner = serve(profile);
const app = await launchDesktop();
const win = await app.firstWindow({ timeout: 5000 });
async function resize(width, height) {
	await app.evaluate(
		({ BrowserWindow }, size) =>
			BrowserWindow.getAllWindows()[0].setSize(...size),
		[width, height],
	);
	await expect
		.poll(() => win.evaluate(() => [innerWidth, innerHeight]))
		.toEqual([width, height]);
}
await resize(1120, 760);
win.setDefaultTimeout(5000);
const button = (name) => win.getByRole("button", { name, exact: true }).first();
await button("New page").click();
const title = win.getByRole("textbox", { name: "Page title" });
await title.fill("Rendering");
await button("New Codex").click();
await button("Start Codex").click();
await expect(win.getByText(/Conversation added/)).toBeVisible();
await button("Refresh list").click();
const database = `${profile}/pages.sqlite`;
const db = new DatabaseSync(database);
const { rig, session } = db
	.prepare("SELECT rig,session FROM conversations")
	.get();
assert.ok(session);
function launch(args, code = 0) {
	let child;
	const done = new Promise((resolve, reject) => {
		child = execFile(
			"target/debug/rig",
			["conversation", ...args],
			{ timeout: 12000 },
			(error, stdout, stderr) => {
				try {
					assert.equal(
						error?.code ?? 0,
						code,
						JSON.stringify({ args, stdout, stderr, error }),
					);
					assert.equal(stderr, "");
					const reply = JSON.parse(stdout);
					if (code) {
						assert.ok(reply.error);
						assert.equal(
							reply.outcome,
							code === 2 ? "unknown" : "notDispatched",
						);
						if (reply.creation) assert.equal(reply.error, reply.message);
					}
					resolve(reply);
				} catch (e) {
					reject(e);
				}
			},
		);
	});
	return { child, done };
}
function cli(args, input = "", code = 0) {
	const { child, done } = launch(args, code);
	// A fast list can exit before even an empty write reaches its pipe.
	child.stdin.end(input.length ? input : undefined);
	return done;
}
const list = (dir = profile, code = 0) =>
	cli(["list", "--profile", dir], "", code);
const status = () => cli(["status", rig, "--profile", profile]);
const read = (code = 0) => cli(["read", rig, "--profile", profile], "", code);
const sendArgs = (id = crypto.randomUUID()) => [
	"send",
	rig,
	"--profile",
	profile,
	"--client-id",
	id,
];
const send = (input, code = 0, id) => cli(sendArgs(id), input, code);
assert.deepEqual((await list()).conversations, [
	{ id: rig, number: 1, nodes: [1], page: 1, title: "Rendering" },
]);
assert.equal((await status()).status.type, "idle");
assert.equal(
	(await cli(["status", "1", "--profile", profile])).status.type,
	"idle",
);
assert.deepEqual((await read()).turns, []);
await cli(["list"], "", 1);
await list("/fixture/absent", 1);
assert.ok(!existsSync("/fixture/absent"));
const other = "/fixture/other";
mkdirSync(other);
copyFileSync(database, `${other}/pages.sqlite`);
const copy = new DatabaseSync(`${other}/pages.sqlite`);
copy.exec("UPDATE pages SET title='Other'");
assert.equal((await list(other)).conversations[0].title, "Other");
await cli(["read", rig, "--profile", other], "", 1);
copy.exec("PRAGMA user_version=5");
await list(other, 1);
assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 5);
copy.close();
symlinkSync(profile, "/fixture/alias");
await list("/fixture/alias", 1);
for (const bad of ["  ", Buffer.from([255]), "x".repeat(65537)])
	await send(bad, 1);
await cli(sendArgs("invalid"), "RIGinvalid", 1);
await cli(["status", session, "--profile", profile], "", 1);
// Linux syscall numbers for read(2) on the standalone Codex targets.
const readNumber = { x64: "0", arm64: "63" }[process.arch];
assert.ok(readNumber, `Unknown read syscall for ${process.arch}`);
const input = 'RIGidle "hello"\nsecond line\n';
const slow = launch(sendArgs());
slow.child.stdin.write(input);
// Commit deletion while the sender is blocked in read(fd=0), before EOF.
await expect
	.poll(() =>
		readFileSync(`/proc/${slow.child.pid}/syscall`, "utf8")
			.split(" ")
			.slice(0, 2),
	)
	.toEqual([readNumber, "0x0"]);
db.exec(
	"UPDATE pages SET deleted=1; BEGIN IMMEDIATE; UPDATE pages SET title='editing'",
);
slow.child.stdin.end();
const idle = await slow.done;
assert.deepEqual((await list()).conversations, []);
assert.equal(idle.delivery, "queued");
assert.ok(idle.queueId);
assert.equal(idle.threadId, session);
db.exec("ROLLBACK; UPDATE pages SET deleted=NULL; BEGIN EXCLUSIVE");
await send("RIGlocked", 1);
db.exec("ROLLBACK; BEGIN IMMEDIATE; UPDATE pages SET title='editing'");
assert.equal((await list()).conversations[0].title, "Rendering");
db.exec("ROLLBACK");
const answered = async (count) =>
	expect
		.poll(async () => (await read()).turns.filter((t) => t.answered).length, {
			timeout: 10000,
		})
		.toBe(count);
await answered(1);
const [first] = (await read()).turns;
assert.deepEqual(first.messages[0], {
	role: "user",
	texts: [input],
	clientId: idle.clientId,
});
assert.equal(first.messages.at(-1).text, "answer-RIGidle");
console.log("PASS idle and contention");

// Intercept only disposable daemon replies. Forward requests to the original socket.
const { ws: Socket, wsServer: Server } = createRequire(import.meta.url)(
	"playwright-core/lib/utilsBundle",
);
renameSync(socket, `${socket}.real`);
const http = createServer();
const server = new Server({ server: http });
const calls = [];
let fault = "";
const held = Promise.withResolvers();
const release = Promise.withResolvers();
let pause;
let blocked;
let stall;
const nativeNames = new Map();
const activityReads = [];
server.on("connection", (client) => {
	let activity = false;
	const methods = new Map();
	const upstream = new Socket(`ws+unix://${socket}.real:/`);
	client.on("close", () => upstream.terminate());
	client.on("message", async (bytes) => {
		const request = JSON.parse(bytes);
		if (request.method === "initialize")
			activity = request.params.clientInfo.name === "rig-activity";
		if (activity && !["initialize", "initialized"].includes(request.method)) {
			assert.equal(request.method, "thread/read");
			assert.equal(request.params.includeTurns, false);
			activityReads.push(request.params.threadId);
			if (blocked === request.params.threadId) return;
			if (stall) {
				stall.resolve();
				return;
			}
		}
		if (request.method === "thread/name/set")
			nativeNames.set(request.params.threadId, request.params.name);
		calls.push(request.method);
		if (request.id) methods.set(request.id, request.method);
		if (request.method === "thread/queue/list") request.params.limit = 1;
		if (upstream.readyState === Socket.CONNECTING) await once(upstream, "open");
		upstream.send(JSON.stringify(request));
	});
	upstream.on("message", async (bytes) => {
		const reply = JSON.parse(bytes);
		if (methods.get(reply.id) === "thread/start") {
			if (fault === "dropStart") return client.terminate();
			if (pause) {
				const current = pause;
				pause = undefined;
				current.arrived.resolve();
				await current.resume.promise;
			}
		}
		const thread = reply.result?.thread;
		if (thread) {
			if (!activity && fault === "hold") {
				held.resolve();
				await release.promise;
			}
			if (fault === "wrong") thread.sessionId = crypto.randomUUID();
			if (fault === "fork") thread.forkedFromId = crypto.randomUUID();
			if (fault === "cwd") thread.cwd = "/wrong";
			if (fault === "redirect" && thread.turns.length)
				thread.id = crypto.randomUUID();
			if (fault === "missing")
				thread.path = `${root}/sessions/rollout-2026-01-02T03-04-05-${session}.jsonl`;
			if (fault === "large" && thread.turns.length)
				thread.preview = "x".repeat(4 * 1024 * 1024);
		}
		const receipt = reply.result?.queuedSubmission;
		if (receipt) {
			if (fault === "drop") return client.terminate();
			if (fault === "timeout") return;
			if (fault === "mismatch")
				receipt.clientUserMessageId = crypto.randomUUID();
		}
		client.send(JSON.stringify(reply));
	});
});
http.listen(socket);
await once(http, "listening");
fault = "hold";
const pending = status();
await held.promise;
await title.fill("Committed");
await expect
	.poll(() => db.prepare("SELECT title FROM pages").get().title, {
		timeout: 3000,
	})
	.toBe("Committed");
release.resolve();
await pending;
for (fault of ["wrong", "missing", "cwd", "fork"]) await send("RIGwrong", 1);
assert.ok(!calls.includes("thread/queue/add"));
for (fault of ["redirect", "large"]) await read(1);
fault = "";
const busy = await send("RIGhold");
assert.equal(busy.delivery, "queued");
await expect.poll(() => seen).toEqual(["RIGidle", "RIGhold"]);
const keys = [];
for (fault of ["drop", "timeout", "mismatch"]) {
	const clientId = crypto.randomUUID();
	keys.push(clientId);
	const result = await send("RIGnext", 2, clientId);
	assert.deepEqual(result, {
		id: rig,
		threadId: session,
		clientId,
		delivery: "uncertain",
		error:
			"Could not confirm delivery. Check the queue and history before retrying.",
		outcome: "unknown",
	});
}
fault = "";
const active = await status();
assert.equal(active.status.type, "active");
assert.deepEqual(
	active.queue.map((q) => q.clientId),
	keys,
);
assert.equal(calls.filter((m) => m === "thread/queue/list").length, 4);
assert.equal(calls.filter((m) => m === "thread/queue/add").length, 4);
const inFlight = (await read()).turns;
assert.equal(inFlight.length, 2);
assert.equal(inFlight.at(-1).status, "inProgress");
assert.equal(inFlight.at(-1).answered, false);
gate.resolve();
await answered(5);
const history = (await read()).turns;
assert.deepEqual(
	history.map((t) => t.messages[0].clientId),
	[idle.clientId, busy.clientId, ...keys],
);
assert.deepEqual(seen, ["RIGidle", "RIGhold", "RIGnext", "RIGnext", "RIGnext"]);
console.log(
	"PASS desktop save, busy, lost receipts, pagination and ordered replies",
);
const starts = () => calls.filter((m) => m === "thread/start").length;
const createArgs = (key, page = 1, dir = profile) => [
	"create",
	"--profile",
	dir,
	"--page",
	String(page),
	"--request-id",
	key,
];
const create = (key, code = 0, page = 1) =>
	cli(createArgs(key, page), "", code);
const row = (n) => win.getByText(`Codex #${n}`, { exact: true });
const saved = (id) =>
	db
		.prepare(
			"SELECT session,node AS page,cwd FROM conversations JOIN links USING(rig) WHERE rig=?",
		)
		.get(id);
// Reusing a native thread UUID must never turn it into a selector
// for a second conversation, even when both belong to the same page.
const adds = () =>
	calls.filter((method) => method === "thread/queue/add").length;
const before = adds();
await create(session, 1);
assert.equal(saved(session), undefined);
await cli(["status", session, "--profile", profile], "", 1);
await cli(
	["send", session, "--profile", profile, "--client-id", crypto.randomUUID()],
	"RIGwrong",
	1,
);
assert.equal(adds(), before);
assert.equal(starts(), 0);
const a = crypto.randomUUID();
for (const args of [
	createArgs("bad"),
	...[" ", "a\nb", "x".repeat(97), "a\u202eb"].map((name) => [
		...createArgs(a),
		"--name",
		name,
	]),
	createArgs(a, 0),
	createArgs(a, 99),
	createArgs(a, 1, other),
	createArgs(a, 1, "/fixture/alias"),
	createArgs(a, 1, "/fixture/absent"),
	["create"],
])
	await cli(args, "", 1);
assert.ok(!existsSync("/fixture/absent"));
db.exec("BEGIN IMMEDIATE");
const body = win.getByRole("textbox", { name: "Markdown" });
await body.fill("draft");
await create(a, 1);
await expect(win.getByRole("alert")).toContainText("save");
db.exec("ROLLBACK");
assert.equal(starts(), 0);
await body.press("End");
await win.keyboard.insertText(" pending");
const named = (key, name) => [...createArgs(key), "--name", name];
const firstCreated = await cli(named(a, "  Web UI  "));
assert.deepEqual(firstCreated, {
	id: a,
	nodes: [1],
	page: 1,
	threadId: saved(a).session,
});
await expect(row(2)).toBeVisible();
const sessionRow = (n, page = win) =>
	page
		.locator(".session")
		.filter({ has: page.getByText(`Codex #${n}`, { exact: true }) });
const state = (n, page) => sessionRow(n, page).locator(".activity");
await expect(sessionRow(2)).toContainText("Web UI");
await expect(body).toBeFocused();
await expect(body).toHaveText("draft pending");
await win.keyboard.insertText("!");
assert.equal(db.prepare("SELECT body FROM pages").get().body, "");
await button("Retry").click();
await expect(win.getByRole("status")).toHaveText("Saved");
assert.equal(db.prepare("SELECT body FROM pages").get().body, "draft pending!");

// Lose the CLI receipt after a successful write, then repeat in a fresh process.
const b = crypto.randomUUID();
const full = openSync("/dev/full", "w");
const lost = spawn(
	"target/debug/rig",
	["conversation", ...named(b, "Sidebar reviewer")],
	{
		stdio: ["ignore", full, "inherit"],
	},
);
closeSync(full);
assert.deepEqual(await once(lost, "exit"), [2, null]);
assert.ok(saved(b).session);
const secondCreated = await create(b);
await expect(row(3)).toBeVisible();
assert.deepEqual(await cli(named(b, "Renamed")), secondCreated);
assert.deepEqual(
	(await list()).conversations.map(({ id, name }) => [id, name]),
	[
		[rig, undefined],
		[a, "Web UI"],
		[b, "Sidebar reviewer"],
	],
);
await cli(["status", "Web UI", "--profile", profile], "", 1);
for (const { id, threadId } of [firstCreated, secondCreated])
	assert.equal(nativeNames.get(threadId), `rig-${id}`);
assert.equal(starts(), 2);
assert.notEqual(firstCreated.threadId, secondCreated.threadId);
assert.deepEqual(seen, ["RIGidle", "RIGhold", "RIGnext", "RIGnext", "RIGnext"]);
for (const [{ id, threadId }, marker] of [
	[firstCreated, "RIGone"],
	[secondCreated, "RIGtwo"],
]) {
	assert.equal(saved(id).cwd, `conversations/${id}`);
	const inspect = (op) => cli([op, id, "--profile", profile]);
	assert.equal((await inspect("status")).threadId, threadId);
	assert.deepEqual((await inspect("read")).turns, []);
	const receipt = await cli(
		["send", id, "--profile", profile, "--client-id", crypto.randomUUID()],
		marker,
	);
	assert.equal(receipt.delivery, "queued");
	if (id === a) {
		await expect(state(2)).toHaveText("Working");
		await expect(state(3)).toHaveText("Idle");
		await expect(sessionRow(3)).toContainText("Sidebar reviewer");
		await win.screenshot({ path: "/shots/working.png" });
		await resize(560, 360);
		await sessionRow(3).scrollIntoViewIfNeeded();
		await win.screenshot({ path: "/shots/narrow.png" });
		await resize(1120, 760);
		blocked = threadId;
		await expect(state(2)).toHaveText("Unavailable");
		await expect(state(1)).toHaveText("Idle");
		await expect(state(3)).toHaveText("Idle");
		blocked = undefined;
		await expect(state(2)).toHaveText("Working");
		// Withhold all three reads. The write and foreground Check must
		// complete while the old Working observation is still pending.
		stall = Promise.withResolvers();
		await stall.promise;
		await body.press("End");
		await win.keyboard.insertText(" saved");
		await sessionRow(2).getByText("Check").click();
		await expect(win.getByText(/#2 · Codex thread found/)).toBeVisible();
		assert.equal(
			db.prepare("SELECT body FROM pages").get().body,
			"draft pending! saved",
		);
		assert.equal(await state(2).textContent(), "Working");
		await expect(state(2)).toHaveText("Unavailable");
		stall = undefined;
		worker.resolve();
		await expect(state(2)).toHaveText("Idle");
	}
	await expect
		.poll(async () => (await inspect("read")).turns.map((t) => t.answered))
		.toEqual([true]);
	const [{ messages }] = (await inspect("read")).turns;
	assert.equal(messages[0].clientId, receipt.clientId);
	assert.equal(messages.at(-1).text, `answer-${marker}`);
}
console.log(
	"PASS create, unsaved draft, lost output, replay and distinct answers",
);

async function pauseStart(key, code = 0, page = 1) {
	const arrived = Promise.withResolvers();
	const resume = Promise.withResolvers();
	pause = { arrived, resume };
	const done = cli([...createArgs(key, page), "--name", "Web UI"], "", code);
	await arrived.promise;
	return { done, release: resume.resolve };
}
await button("New Codex").click();
const c = crypto.randomUUID();
const flight = await pauseStart(c);
assert.equal((await create(c, 2)).creation, "uncertain");
const d = crypto.randomUUID();
await create(d, 1);
const checkbox = win.getByRole("checkbox");
await checkbox.check();
flight.release();
const third = await flight.done;
assert.deepEqual(await create(c), third);
await expect(checkbox).toHaveCount(0);
await expect(button("Start Codex")).toBeEnabled();
const next = await pauseStart(d);
await expect(checkbox).toBeVisible();
await expect(checkbox).not.toBeChecked();
await expect(button("Start Codex")).toBeDisabled();
await checkbox.check();
await button("Start Codex").click();
await expect(row(6)).toBeVisible();
next.release();
await next.done;
await expect(win.getByRole("button", { name: /Codex #5/ })).toBeEnabled();
assert.equal(starts(), 5);

// Leave while a sweep for page one is in flight. A late response
// must not put any of its workers on the new page.
stall = Promise.withResolvers();
await stall.promise;
await button("New page").click();
stall = undefined;
await title.fill("Committed");
await expect(win.locator(".session")).toHaveCount(0);
await expect(win.getByRole("status")).toHaveText("Saved");
await create(a, 1, 2);
const deletedKey = crypto.randomUUID();
const deleting = await pauseStart(deletedKey, 0, 2);
await win.locator("#page-2").press("Delete");
await win
	.getByRole("dialog", { name: "Confirm deletion" })
	.getByRole("button", { name: "Delete", exact: true })
	.click();
await expect(win.locator("#page-2")).toHaveCount(0);
deleting.release();
const winner = await deleting.done;
assert.equal(winner.threadId, saved(deletedKey).session);
assert.deepEqual(await create(deletedKey, 0, 2), winner);
await create(saved(deletedKey).session, 1);
await create(crypto.randomUUID(), 1, 2);
await expect(row(7)).toHaveCount(0);
await win.getByRole("button", { name: /Undo deletion/ }).click();
await expect(row(7)).toBeVisible();
await expect(sessionRow(7)).toContainText("Web UI");
await expect(win.locator(".session")).toHaveCount(1);
await expect(state(7)).toHaveText("Idle");
fault = "wrong";
await expect(state(7)).toHaveText("Unavailable");
fault = "";
await expect(state(7)).toHaveText("Idle");
activityReads.length = 0;
await expect.poll(() => activityReads.length).toBeGreaterThan(0);
assert.deepEqual([...new Set(activityReads)], [saved(deletedKey).session]);
assert.equal(
	(await create(deletedKey, 0, 2)).threadId,
	saved(deletedKey).session,
);
assert.equal(starts(), 6);
fault = "dropStart";
const orphan = crypto.randomUUID();
assert.equal((await create(orphan, 2, 2)).creation, "uncertain");
fault = "";
assert.equal((await create(orphan, 2, 2)).creation, "uncertain");
await create(crypto.randomUUID(), 1, 2);
assert.equal(saved(orphan).session, null);
await expect(
	win.getByRole("button", { name: /Codex #8.*Uncertain/ }),
).toBeDisabled();
// Simulate a stale renderer approving an earlier pending attempt.
const stale = await win.evaluate(async (previous) => {
	const { key } = await window.pages.conversation({
		page: 2,
		action: "preview",
		provider: "codex",
	});
	return window.pages.conversation({
		page: 2,
		action: "start",
		key,
		acknowledged: [previous],
	});
}, c);
assert.match(stale.message, /Check the uncertain launch/);
assert.equal(starts(), 7);
assert.equal(
	db
		.prepare("SELECT count(*) AS n FROM conversations WHERE nonce IS NOT NULL")
		.get().n,
	0,
);
console.log(
	"PASS competing creates, scoped confirmation, deleted page and dropped daemon reply",
);
await new Promise((resolve) => http.close(resolve));
renameSync(`${socket}.real`, socket);
const peer = connect(socket);
await once(peer, "connect");
const closed = new Promise((resolve) => peer.on("close", resolve));
peer.on("error", () => {});
process.kill(pid, "SIGKILL");
await closed;
await send("RIGoffline", 1);
await expect(state(7)).toHaveText("Unavailable");
assert.equal(
	(await list()).conversations.find((c) => c.id === a).name,
	"Web UI",
);
await win.locator("#page-1").click();
await expect(body).toHaveText("draft pending! saved");
await app.close();
const restarted = await launchDesktop();
const restored = await restarted.firstWindow({ timeout: 5000 });
await expect(restored.getByRole("textbox", { name: "Markdown" })).toHaveText(
	"draft pending! saved",
);
await expect(sessionRow(2, restored)).toContainText("Web UI");
await expect(sessionRow(3, restored)).toContainText("Sidebar reviewer");
await expect(state(2, restored)).toHaveText("Unavailable");
const offline = crypto.randomUUID();
assert.equal((await create(a, 2)).creation, "uncertain");
assert.equal(saved(offline), undefined);
await assert.rejects(once(connect(socket), "connect"), {
	code: "ECONNREFUSED",
});
// This private namespace has no user service manager. Verify the guidance
// and that retrying after the explicit daemon start creates exactly one row.
assert.match((await create(offline, 1)).error, /systemd user manager/);
assert.equal(saved(offline), undefined);
daemon("start");
const recovered = await create(offline);
assert.equal(saved(offline).session, recovered.threadId);
assert.deepEqual(await create(offline), recovered);
assert.equal(daemon("version").status, "running");
await expect(state(2, restored)).toHaveText("Unloaded");
await expect(state(3, restored)).toHaveText("Unloaded");
assert.equal(
	(await cli(["status", a, "--profile", profile])).status.type,
	"notLoaded",
);
assert.equal((await status()).status.type, "notLoaded");
assert.equal((await send("RIGcold", 1)).error, "notLoaded");
assert.deepEqual(
	(await read()).turns.map((t) => t.id),
	history.map((t) => t.id),
);
const cold = await status();
assert.equal(cold.status.type, "notLoaded");
assert.deepEqual(cold.queue, []);
assert.equal(cold.threadId, session);
assert.equal(seen.length, 7);
assert.deepEqual(await create(a), firstCreated);
assert.equal(db.prepare("SELECT count(*) AS n FROM conversations").get().n, 9);
db.close();
await restarted.close();
await owner.stop();
assert.equal(daemon("stop").status, "stopped");
console.log("PASS unloaded and unavailable daemon");
process.exit();
