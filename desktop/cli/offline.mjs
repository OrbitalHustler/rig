import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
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

assert.equal(process.cwd(), "/app");
assert.equal(process.env.HOME, "/fixture");
const profile = "/fixture/profile";
assert.equal(process.env.RIG_PROFILE, profile);
const root = "/fixture/.codex";
const socket = `${root}/app-server-control/app-server-control.sock`;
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
[projects."/fixture/profile/nodes/1"]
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
const app = await _electron.launch({
	executablePath: "/app/node_modules/electron/dist/electron",
	args: ["--ozone-platform=headless", "--disable-gpu", "desktop/main.cjs"],
	env: process.env,
	chromiumSandbox: true,
	timeout: 10000,
});
const win = await app.firstWindow({ timeout: 5000 });
win.setDefaultTimeout(5000);
const button = (name) => win.getByRole("button", { name, exact: true }).first();
await button("New page").click();
const title = win.getByRole("textbox", { name: "Page title" });
await title.fill("Rendering");
await button("New Codex").click();
await button("Start Codex").click();
await expect(win.getByText(/Conversation added/)).toBeVisible();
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
					resolve(JSON.parse(stdout));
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
	child.stdin.end(input);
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
	{ id: rig, number: 1, page: 1, title: "Rendering" },
]);
assert.equal((await status()).status.type, "idle");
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
const slow = launch(sendArgs(), 1);
slow.child.stdin.write("RIGslow");
// Commit deletion while the sender is blocked in read(fd=0), before EOF.
await expect
	.poll(() =>
		readFileSync(`/proc/${slow.child.pid}/syscall`, "utf8")
			.split(" ")
			.slice(0, 2),
	)
	.toEqual([readNumber, "0x0"]);
db.exec("UPDATE pages SET deleted=1");
slow.child.stdin.end();
await slow.done;
assert.deepEqual((await list()).conversations, []);
db.exec("UPDATE pages SET deleted=NULL");
for (const change of [
	"provider='claude'",
	"root='/wrong'",
	"session=NULL",
	"cwd='/wrong'",
]) {
	db.exec(`UPDATE conversations SET ${change}`);
	if (change === "provider='claude'" || change === "session=NULL") {
		assert.deepEqual((await list()).conversations, []);
	}
	await send("RIGbad", 1);
	db.prepare(
		"UPDATE conversations SET provider='codex',root=?,session=?,cwd=?",
	).run(root, session, `${profile}/nodes/1`);
}
db.exec("BEGIN EXCLUSIVE");
await send("RIGlocked", 1);
db.exec("ROLLBACK; BEGIN IMMEDIATE; UPDATE pages SET title='editing'");
assert.equal((await list()).conversations[0].title, "Rendering");
const input = 'RIGidle "hello"\nsecond line\n';
const idle = await send(input);
assert.equal(idle.delivery, "queued");
assert.ok(idle.queueId);
assert.equal(idle.threadId, session);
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
server.on("connection", (client) => {
	const upstream = new Socket(`ws+unix://${socket}.real:/`);
	client.on("close", () => upstream.terminate());
	client.on("message", async (bytes) => {
		const request = JSON.parse(bytes);
		calls.push(request.method);
		if (request.method === "thread/queue/list") request.params.limit = 1;
		if (upstream.readyState === Socket.CONNECTING) await once(upstream, "open");
		upstream.send(JSON.stringify(request));
	});
	upstream.on("message", async (bytes) => {
		const reply = JSON.parse(bytes);
		const thread = reply.result?.thread;
		if (thread) {
			if (fault === "hold") {
				held.resolve();
				await release.promise;
			}
			if (fault === "wrong") thread.sessionId = crypto.randomUUID();
			if (fault === "fork") thread.forkedFromId = crypto.randomUUID();
			if (fault === "cwd") thread.cwd = "/wrong";
			if (fault === "redirect" && thread.turns.length)
				thread.id = crypto.randomUUID();
			if (fault === "missing")
				thread.path = `${root}/sessions/rollout-missing-${session}.jsonl`;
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
await new Promise((resolve) => http.close(resolve));
renameSync(`${socket}.real`, socket);
const peer = connect(socket);
await once(peer, "connect");
const closed = new Promise((resolve) => peer.on("close", resolve));
peer.on("error", () => {});
process.kill(pid, "SIGKILL");
await closed;
await send("RIGoffline", 1);
daemon("start");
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
assert.equal(seen.length, 5);
assert.equal(db.prepare("SELECT count(*) AS n FROM conversations").get().n, 1);
db.close();
await app.close();
console.log("PASS unloaded and unavailable daemon");
process.exit();
