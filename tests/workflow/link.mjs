import assert from "node:assert/strict";

import { once } from "node:events";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	renameSync,
	unlinkSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { expect } from "@playwright/test";

const { ws: Socket, wsServer: Server } = createRequire(import.meta.url)(
	"playwright-core/lib/utilsBundle",
);

// Keep the native client connected throughout. Correlate replies independently
// of turn notifications, including multiple messages in one socket read.
export async function connect(socket) {
	const client = new Socket(`ws+unix://${socket}:/`);
	await once(client, "open");
	let id = 0;
	const pending = new Map();
	client.on("message", (bytes) => {
		const msg = JSON.parse(bytes);
		if (!pending.has(msg.id)) return;
		assert.ok(msg.result, JSON.stringify(msg.error));
		pending.get(msg.id)(msg.result);
		pending.delete(msg.id);
	});
	function call(method, params) {
		return new Promise((resolve) => {
			pending.set(++id, resolve);
			client.send(JSON.stringify({ id, method, params }));
		});
	}
	await call("initialize", {
		clientInfo: { name: "studio", version: "1" },
		capabilities: { experimentalApi: true },
	});
	client.send(JSON.stringify({ method: "initialized" }));
	return { client, call };
}

// Force short real pages and inject failures only on the private Rig socket.
export async function intercept(socket) {
	renameSync(socket, `${socket}.real`);
	const http = createServer();
	const server = new Server({ server: http });
	const log = { calls: [], fault: "" };
	server.on("connection", (client) => {
		const upstream = new Socket(`ws+unix://${socket}.real:/`);
		client.on("close", () => upstream.terminate());
		client.on("message", async (bytes) => {
			const req = JSON.parse(bytes);
			log.calls.push(req);
			if (log.fault === "queued" && req.method === "thread/queue/list")
				return client.send(
					JSON.stringify({
						id: req.id,
						result: {
							data: [
								{ id: "queued", clientUserMessageId: crypto.randomUUID() },
							],
							nextCursor: null,
						},
					}),
				);
			if (log.fault === "beforeResume" && req.method === "thread/resume")
				return client.terminate();
			if (req.method === "thread/list") {
				req.params.limit = 2;
				if (log.fault === "list" && req.params.cursor)
					return client.terminate();
			}
			if (upstream.readyState === Socket.CONNECTING)
				await once(upstream, "open");
			upstream.send(JSON.stringify(req));
		});
		upstream.on("message", (bytes) => {
			const msg = JSON.parse(bytes);
			if (msg.result?.thread && log.fault === "missing") {
				Object.assign(msg.result.thread, {
					name: log.managedName,
					status: { type: "idle" },
					preview: "",
					path: log.missing,
				});
			}
			if (msg.result?.thread && log.fault === "identity")
				msg.result.thread.sessionId = crypto.randomUUID();
			if (msg.result?.thread && log.fault === "attached")
				msg.result.thread.attachedToThreadId = crypto.randomUUID();
			if (msg.result?.thread && log.fault === "fork")
				msg.result.thread.forkedFromId = crypto.randomUUID();
			if (msg.result?.thread && log.fault === "owner")
				msg.result.thread.path = log.wrongOwner;
			if (msg.result?.thread?.turns?.length && log.fault === "history")
				msg.result.thread.path = log.original;
			if (msg.result?.data && log.fault === "cycle")
				msg.result.nextCursor = "repeat";
			client.send(JSON.stringify(msg));
		});
	});
	http.listen(socket);
	await once(http, "listening");
	return {
		log,
		close() {
			http.close();
			renameSync(`${socket}.real`, socket);
		},
	};
}

export async function testLink({
	execute,
	app,
	win,
	rig,
	profile,
	root,
	cli,
	answer,
	tool,
	finished,
	worker,
	task,
	setModel,
}) {
	const button = (name) =>
		win.getByRole("button", { name, exact: true }).first();
	const browse = () => button("Link existing Codex").click();
	const search = win.getByRole("textbox", { name: /Search name/ });
	const options = win.locator(".matches button");
	await button("New page").click();
	await win.getByRole("textbox", { name: "Page title" }).fill("Planning");
	await browse();
	await expect(win.getByText(/No saved Codex/)).toBeVisible();
	await search.press("Escape");

	const socket = `${root}/app-server-control/app-server-control.sock`;
	const { client, call } = await connect(socket);
	const held = Promise.withResolvers();
	const release = Promise.withResolvers();
	const coordinator = {};
	let identity;
	setModel(async (input, id) => {
		const last = input.findLast(
			(m) => m.type === "function_call_output" || m.role === "user",
		);
		if (id === coordinator.id && !identity) {
			if (!coordinator.call) {
				held.resolve();
				await release.promise;
				return tool(
					"exec_command",
					{ cmd: `"${rig}" whoami --profile ${profile}`, yield_time_ms: 10000 },
					coordinator,
				);
			}
			assert.equal(last.call_id, coordinator.call.id);
			identity = JSON.parse(last.output.split("Output:\n")[1]);
		}
		return answer("Reviewed the plan.");
	});
	const read = async (id) =>
		(await call("thread/read", { threadId: id, includeTurns: true })).thread;
	async function seed(folder, name, prompt, parent) {
		const cwd = `/fixture/work/${folder}`;
		mkdirSync(cwd, { recursive: true });
		const {
			thread: { id },
		} = parent
			? await call("thread/fork", { threadId: parent, cwd })
			: await call("thread/start", { cwd, historyMode: "paginated" });
		if (name) await call("thread/name/set", { threadId: id, name });
		if (parent) {
			const { turn } = await call("turn/start", {
				threadId: id,
				input: [{ type: "text", text: "Discard this draft" }],
			});
			await expect
				.poll(
					async () =>
						(await read(id)).turns.find((t) => t.id === turn.id)?.status,
				)
				.toBe("completed");
			const original = await read(id);
			assert.ok(original.path.endsWith(`-${id}.jsonl`));
			assert.equal(original.turns.at(-1).id, turn.id);
			await call("thread/revert", { threadId: id, beforeTurnId: turn.id });
			const reverted = await read(id);
			assert.match(reverted.path, new RegExp(`-${id}_[a-f0-9-]{36}[.]jsonl$`));
			assert.equal(reverted.turns.length, 1);
			coordinator.original = original.path;
			coordinator.current = reverted.path;
			coordinator.id = id;
		}
		await call("turn/start", {
			threadId: id,
			input: [{ type: "text", text: prompt }],
		});
		if (parent) await held.promise;
		else
			await expect
				.poll(async () => (await read(id)).turns[0]?.status)
				.toBe("completed");
		return id;
	}
	const early = await seed(
		"graphics",
		"Frame budget",
		"Check the cost of terrain shadows",
	);
	await seed("rendering", null, "Review the render pipeline");
	const name = "Release planning";
	const parentId = await seed(
		"mobile",
		name,
		"Compare the mobile rollout dates",
	);
	const id = await seed(
		"desktop",
		name,
		"Coordinate desktop releases",
		parentId,
	);
	const before = await read(id);
	assert.notEqual(id, parentId);
	assert.equal(before.forkedFromId, parentId);
	assert.equal(before.sessionId, id);
	assert.equal(before.parentThreadId, null);
	assert.equal(before.attachedToThreadId ?? null, null);
	assert.equal(before.cwd, "/fixture/work/desktop");
	const parentBefore = await read(parentId);
	assert.equal(parentBefore.cwd, "/fixture/work/mobile");
	assert.notEqual(before.path, parentBefore.path);
	assert.equal(before.path, coordinator.current);
	assert.equal(before.turns.length, 2);
	const proxy = await intercept(socket);
	const { log } = proxy;
	log.fault = "list";
	await browse();
	await expect(button("Try again")).toBeVisible();
	log.fault = "cycle";
	await button("Try again").click();
	await expect(button("Try again")).toBeVisible();
	log.fault = "";
	await button("Try again").click();
	await expect(options).toHaveCount(4);
	await expect(search).toBeFocused();
	await expect(options.last()).toContainText(early.slice(-10));
	await expect(options.first()).toContainText(id.slice(-10));
	await win.screenshot({ path: "/screens/link.png" });
	await search.fill("missing");
	await expect(win.getByText("No matching conversations")).toBeVisible();
	for (const [q, thread] of [
		["terrain SHADOWS", early],
		[parentId, parentId],
		["/work/graphics", early],
		[id, id],
	]) {
		await search.fill(q);
		await expect(options).toHaveCount(1);
		await expect(options.first()).toContainText(thread.slice(-10));
	}
	// A real file with the selected ID only in the rollout slot must not bind.
	log.wrongOwner = parentBefore.path.replace(".jsonl", `_${id}.jsonl`);
	for (const fault of ["attached", "identity", "owner"]) {
		if (fault === "owner") copyFileSync(parentBefore.path, log.wrongOwner);
		log.fault = fault;
		await search.press("Enter");
		await expect(win.getByText(/Could not link/)).toBeVisible();
		await expect(win.locator(".session")).toHaveCount(0);
		if (fault === "owner") unlinkSync(log.wrongOwner);
		log.fault = "";
		await browse();
		await expect(options).toHaveCount(4);
		await search.fill(id);
	}
	renameSync(before.path, `${before.path}.held`);
	await options.first().click();
	await expect(win.getByText(/Could not link/)).toBeVisible();
	await expect(win.locator(".session")).toHaveCount(0);
	renameSync(`${before.path}.held`, before.path);
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].setSize(560, 360),
	);
	await browse();
	await expect(options).toHaveCount(4);
	await search.press("ArrowUp");
	await expect(options.last()).toBeInViewport({ ratio: 1 });
	await search.fill(name);
	await expect(options).toHaveCount(2);
	await expect(options.first()).toBeInViewport({ ratio: 1 });
	await expect(options.first()).toContainText(id.slice(-10));
	await expect(options.last()).toContainText(parentId.slice(-10));
	await win.screenshot({ path: "/screens/link-narrow.png" });
	await search.press("Enter");
	await expect(win.getByText(/Conversation linked/)).toBeVisible();
	await expect(win.getByText("Working", { exact: true })).toBeVisible({
		timeout: 8000,
	});
	await button("Check").click();
	await expect(win.getByText(/Codex thread found/)).toBeVisible();
	assert.ok(
		log.calls.some((c) => c.method === "thread/list" && c.params.cursor),
	);
	for (const { method, params } of log.calls) {
		assert.ok(
			["initialize", "initialized", "thread/list", "thread/read"].includes(
				method,
			),
			method,
		);
		if (method === "thread/read") assert.equal(params.includeTurns, false);
	}
	const after = await read(id);
	for (const field of ["name", "id", "sessionId", "cwd", "path", "turns"])
		assert.deepEqual(after[field], before[field]);
	const linked = (await cli("list")).conversations.at(-1);
	assert.equal(linked.name, name);
	assert.equal(linked.page, 2);
	assert.notEqual(linked.id, id);
	const open = win
		.locator(".session")
		.filter({ hasText: /Codex #.*Linked/ })
		.getByTitle(/^Open in Herdr App/);
	await expect(open).toHaveAttribute(
		"title",
		/Open in Herdr App.*work\/desktop/,
	);
	await win.screenshot({ path: "/screens/linked.png" });
	renameSync(before.cwd, `${before.cwd}.held`);
	await open.click();
	await expect(win.getByText(/Session unavailable/)).toBeVisible();
	renameSync(`${before.cwd}.held`, before.cwd);
	// Even an idle, empty import named like a Rig launch must never bootstrap.
	log.managedName = `rig-${linked.id}`;
	log.missing = `${root}/sessions/rollout-2026-01-02T03-04-05-${id}.jsonl`;
	log.fault = "missing";
	const startOpen = log.calls.length;
	await open.click();
	await expect(win.getByText(/Codex history unavailable/)).toBeVisible();
	const reads = log.calls
		.slice(startOpen)
		.filter((c) => c.method === "thread/read");
	assert.ok(
		reads.length &&
			reads.every(
				(c) => c.params.threadId === id && c.params.includeTurns === false,
			),
	);
	log.fault = "";
	await open.click();
	await expect(win.getByText(/Herdr App unavailable/)).toBeVisible();
	const status = await cli("status", linked.id);
	assert.equal(status.threadId, id);
	assert.equal(status.status.type, "active");
	const env = { ...process.env, CODEX_THREAD_ID: id, CODEX_SESSION_ID: id };
	for (const [cwd, session, dir] of [
		[before.cwd, parentId, profile],
		["/fixture", id, profile],
		[before.cwd, id, "/fixture"],
	]) {
		await assert.rejects(
			execute(rig, ["whoami", "--profile", dir], {
				cwd,
				env: { ...env, CODEX_SESSION_ID: session },
			}),
			(e) => e.code === 1 && !!JSON.parse(e.stdout).error,
		);
	}
	release.resolve();
	await finished(linked, 2);
	assert.deepEqual(identity, {
		id: linked.id,
		page: 2,
		profile,
		executable: rig,
	});
	const clientId = crypto.randomUUID();
	const send = execute(
		rig,
		[
			"conversation",
			"send",
			linked.id,
			"--profile",
			profile,
			"--client-id",
			clientId,
		],
		{ timeout: 10000 },
	);
	send.child.stdin.end("Review the desktop schedule");
	const sent = JSON.parse((await send).stdout);
	assert.equal(sent.threadId, id);
	assert.equal(sent.delivery, "queued");
	await finished(linked, 3);
	const wake = JSON.parse(
		(
			await execute(rig, [
				"wake",
				worker,
				"--client-id",
				task,
				"--coordinator",
				linked.id,
				"--profile",
				profile,
				"--timeout",
				"10",
			])
		).stdout,
	);
	assert.equal(wake.delivery, "queued");
	await finished(linked, 4);
	// Both files belong to the same thread. A read must stay on one version.
	assert.ok(existsSync(coordinator.original));
	log.original = coordinator.original;
	log.fault = "history";
	await assert.rejects(
		cli("read", linked.id),
		(e) => e.code === 1 && JSON.parse(e.stdout).error === "Thread changed",
	);
	log.fault = "";
	const history = await cli("read", linked.id);
	assert.equal(history.turns.length, 4);
	assert.ok(!JSON.stringify(history).includes("Discard this draft"));
	assert.equal(history.threadId, id);
	assert.deepEqual(history.turns[0].messages[0].texts, [
		"Compare the mobile rollout dates",
	]);
	assert.deepEqual(history.turns[1].messages[0].texts, [
		"Coordinate desktop releases",
	]);
	assert.equal(history.turns[2].messages[0].clientId, clientId);
	assert.equal(history.turns[3].messages[0].clientId, wake.clientId);
	assert.deepEqual(
		log.calls
			.filter((c) => c.method === "thread/queue/add")
			.map((c) => c.params.threadId),
		[id, id],
	);
	assert.deepEqual((await read(parentId)).turns, parentBefore.turns);
	// Managed launch and a linked conversation can coexist even when
	// the managed directory subsequently goes missing.
	await button("New Codex").click();
	await button("Start Codex").click();
	await expect(win.getByText(/Conversation added/)).toBeVisible();
	const managed = `${profile}/nodes/2`;
	renameSync(managed, `${managed}.held`);
	await expect
		.poll(() => win.evaluate(() => window.pages.activity(2)))
		.toEqual({ [linked.id]: "Idle" });
	renameSync(`${managed}.held`, managed);
	await button("New page").click();
	await browse();
	await expect(options).toHaveCount(3);
	await search.fill(parentId);
	await expect(options).toHaveCount(1);
	await search.fill(id);
	await expect(win.getByText("No matching conversations")).toBeVisible();
	await search.press("Escape");
	// A managed start must reject fork ancestry before naming the thread.
	log.fault = "fork";
	const start = log.calls.length;
	await button("New Codex").click();
	await button("Start Codex").click();
	await expect(win.getByText(/Codex launch uncertain/)).toBeVisible();
	const methods = log.calls.slice(start).map((c) => c.method);
	assert.ok(methods.includes("thread/start"));
	assert.ok(!methods.includes("thread/name/set"));
	proxy.close();
	client.close();
	// Leave the uncertain launch on its own page before testing recovery.
	await button("New page").click();
	await expect(win.locator(".session")).toHaveCount(0);
	console.log("PASS linked coordinator", linked.id);
}
