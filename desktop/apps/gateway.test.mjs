import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createGateway, hasPending } from "./gateway.cjs";

async function fixture(t) {
	const root = mkdtempSync("/tmp/rig-gateway-");
	const socketPath = join(root, "app.sock");
	mkdirSync(join(root, "frontend"));
	writeFileSync(join(root, "frontend/index.html"), "Counter");
	const calls = [];
	const backend = http.createServer((req, res) => {
		calls.push(req.headers);
		if (req.url === "/api/events") {
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.write("data: ready\n\n");
			return;
		}
		if (calls.length === 1) return res.destroy();
		res.writeHead(200, { ETag: '"1"' });
		req.pipe(res);
	});
	backend.listen(socketPath);
	await once(backend, "listening");
	let leases = 0;
	let views = 0;
	const runtime = {
		bundle: root,
		attach() {
			views++;
			return () => views--;
		},
		async acquire() {
			leases++;
			return {
				socketPath,
				release() {
					leases--;
				},
			};
		},
	};
	const gateways = [];
	t.after(async () => {
		await Promise.all(gateways.map((g) => g.close()));
		backend.closeAllConnections();
		backend.close();
		rmSync(root, { recursive: true });
		assert.equal(leases, 0);
		assert.equal(views, 0);
	});
	async function start(view) {
		const g = await createGateway({
			view,
			runtime,
			root,
			children: async () => [{ id: 7, title: "Task" }],
			open: async (id) => id === 7,
		});
		gateways.push(g);
		return {
			...g,
			request: (path, method = "GET", body, headers = {}) =>
				fetch(g.origin + path, {
					method,
					body,
					headers: { "x-rig-view": g.secret, ...headers },
				}),
		};
	}
	return { start, root, calls };
}

test("one view can only reach its own guest and scoped operations", async (t) => {
	const { start } = await fixture(t);
	const a = await start("left"),
		b = await start("right");
	assert.equal(await (await a.request("/")).text(), "Counter");
	assert.equal((await fetch(a.origin)).status, 403);
	assert.equal(
		(
			await a.request("/rig/children", "GET", undefined, {
				"x-rig-view": b.secret,
			})
		).status,
		403,
	);
	assert.equal(
		(await a.request("/", "GET", undefined, { origin: b.origin })).status,
		403,
	);
	assert.deepEqual(await (await a.request("/rig/children")).json(), [
		{ id: 7, title: "Task" },
	]);
	assert.equal((await a.request("/rig/children?instance=b")).status, 404);
	for (const [payload, status] of [
		[{ id: 7 }, 204],
		[{ id: 7, instance: "b" }, 400],
		[{ id: 8 }, 409],
	]) {
		assert.equal(
			(await a.request("/rig/open", "POST", JSON.stringify(payload))).status,
			status,
		);
	}
	await a.close();
	await assert.rejects(a.request("/"));
	assert.equal((await b.request("/")).status, 200);
});

test("unknown command outcome remains recoverable until that view acknowledges the matching key", async (t) => {
	const { start, root, calls } = await fixture(t);
	const a = await start("left");
	const body = '{"delta":1}';
	const headers = { "if-match": '"0"', "idempotency-key": crypto.randomUUID() };
	const submit = (g) => g.request("/api/command", "POST", body, headers);
	assert.equal((await submit(a)).status, 502);
	assert.ok(hasPending(root));
	assert.equal(calls[0]["x-rig-view"], undefined);
	await a.close();
	const b = await start("right");
	assert.equal(await (await b.request("/rig/pending")).json(), null);
	const again = await start("left");
	assert.deepEqual(await (await again.request("/rig/pending")).json(), {
		revision: '"0"',
		body,
		key: headers["idempotency-key"],
	});
	assert.equal(
		(await again.request("/api/command", "POST", "{}", headers)).status,
		409,
	);
	const result = await submit(again);
	assert.equal(result.headers.get("etag"), '"1"');
	assert.equal(await result.text(), body);
	assert.equal((await again.request("/rig/pending", "DELETE")).status, 409);
	assert.equal(
		(await again.request("/rig/pending", "DELETE", undefined, headers)).status,
		204,
	);
	assert.ok(!hasPending(root));
});

test("deliver an incremental event and revoke an open stream on close", {
	timeout: 5000,
}, async (t) => {
	const { start } = await fixture(t);
	const a = await start("stream");
	const response = await a.request("/api/events");
	const reader = response.body.getReader();
	assert.equal(
		new TextDecoder().decode((await reader.read()).value),
		"data: ready\n\n",
	);
	await a.close();
	await assert.rejects(reader.read());
});

test("refused attachment cannot leave a loopback listener", async (t) => {
	const root = mkdtempSync("/tmp/rig-attach-");
	const servers = [];
	const create = http.createServer;
	t.mock.method(http, "createServer", (...args) => {
		const server = create(...args);
		servers.push(server);
		return server;
	});
	t.after(() => {
		for (const server of servers) server.close();
		rmSync(root, { recursive: true });
	});
	await assert.rejects(
		createGateway({
			root,
			view: "left",
			runtime: {
				bundle: root,
				attach() {
					throw Error("App instance is unavailable");
				},
			},
		}),
		/unavailable/,
	);
	assert.ok(servers.every((server) => !server.listening));
});

test("a reversible pause drains writes and compares the complete handoff without resending", async (t) => {
	const { start, calls } = await fixture(t);
	const gateway = await start("primary");
	const intent = {
		body: '{"delta":1}',
		key: crypto.randomUUID(),
		revision: '"2"',
	};
	const headers = {
		"idempotency-key": intent.key,
		"if-match": intent.revision,
	};
	const post = () =>
		gateway.request("/api/command", "POST", intent.body, headers);
	await gateway.pause();
	gateway.retain(intent);
	gateway.retain({ ...intent });
	for (const other of [
		{ body: "{}" },
		{ key: crypto.randomUUID() },
		{ revision: '"3"' },
	])
		assert.throws(() => gateway.retain({ ...intent, ...other }), /recovery/);
	assert.equal((await gateway.request("/rig/children")).status, 423);
	assert.equal(
		(await gateway.request("/rig/open", "POST", '{"id":7}')).status,
		423,
	);
	assert.equal(
		(await gateway.request("/rig/pending", "DELETE", undefined, headers))
			.status,
		423,
	);
	assert.equal((await post()).status, 423);
	assert.equal(calls.length, 0);
	gateway.resume();
	assert.deepEqual(
		await (await gateway.request("/rig/pending")).json(),
		intent,
	);
	assert.equal((await post()).status, 502);
	assert.equal((await post()).status, 200);
	assert.equal(
		(await gateway.request("/rig/pending", "DELETE", undefined, headers))
			.status,
		204,
	);
	await gateway.pause();
	gateway.retain(intent);
	assert.equal(await (await gateway.request("/rig/pending")).json(), null);
});
