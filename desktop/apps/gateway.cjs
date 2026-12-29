const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { mkdirSync, readdirSync } = require("node:fs");
const http = require("node:http");
const { join } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { isDeepStrictEqual } = require("node:util");
const serveStatic = require("serve-static");
const recovery = require("../recovery.cjs");

function hasPending(root) {
	let files;
	try {
		files = readdirSync(root);
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
	return files.some(
		(name) => name.startsWith(".command-") && name.endsWith(".json"),
	);
}

function reply(res, status, value) {
	res.writeHead(status, { "Content-Type": "application/json" });
	res.end(JSON.stringify(value));
}

async function readBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > 1024 * 1024) throw new Error("Request too large");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

// Only pass application headers. Never pass a view credential or browser cookies.
function select(headers, names) {
	return Object.fromEntries(
		names
			.filter((name) => headers[name] !== undefined)
			.map((name) => [name, headers[name]]),
	);
}

async function forward(runtime, req, res, body) {
	const lease = await runtime.acquire();
	try {
		if (res.destroyed) return;
		const upstream = http.request({
			socketPath: lease.socketPath,
			agent: false,
			path: req.url,
			method: req.method,
			headers: select(req.headers, [
				"content-type",
				"accept",
				"if-match",
				"idempotency-key",
				"last-event-id",
			]),
		});
		const cancel = () => upstream.destroy(new Error("Guest disconnected"));
		res.once("close", cancel);
		try {
			const response = once(upstream, "response");
			upstream.end(body);
			const [incoming] = await response;
			res.off("close", cancel); // pipeline owns cancellation once headers arrive.
			res.writeHead(
				incoming.statusCode,
				select(incoming.headers, ["content-type", "etag", "retry-after"]),
			);
			res.flushHeaders();
			await pipeline(incoming, res);
		} finally {
			res.off("close", cancel);
			upstream.destroy();
		}
	} finally {
		lease.release();
	}
}

async function createGateway({
	root,
	view,
	runtime,
	children,
	open,
	unsaved = new Map(),
	onDurable,
}) {
	if (!/^[\w-]+$/.test(view)) throw new Error("Invalid view key");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const records = recovery(root, "command");
	const current = () => unsaved.get(view) ?? records.read(view);
	const secret = randomUUID();
	const files = serveStatic(join(runtime.bundle, "frontend"), {
		redirect: false,
		cacheControl: false,
	});
	let origin, closing, acknowledged;
	const active = new Set();
	const writes = new Set();
	let paused = false;
	let visit = 0;

	function record(intent) {
		try {
			records.write(view, intent);
		} catch {
			unsaved.set(view, intent);
			return false;
		}
		if (unsaved.delete(view)) onDurable?.();
		return true;
	}

	async function route(req, res) {
		const { headers, method, url } = req;
		if (
			closing ||
			headers["x-rig-view"] !== secret ||
			`http://${headers.host}` !== origin ||
			(headers.origin && headers.origin !== origin)
		)
			return reply(res, 403);
		if (
			paused &&
			((method !== "GET" && method !== "HEAD") || url === "/rig/children")
		)
			return reply(res, 423);
		res.setHeader("Cache-Control", "no-store");
		if (method === "GET" && url === "/rig/children")
			return reply(res, 200, await children());
		if (method === "POST" && url === "/rig/open") {
			const started = visit;
			const body = await readBody(req);
			if (started !== visit) return reply(res, 409);
			let input;
			try {
				input = JSON.parse(body);
			} catch {
				return reply(res, 400);
			}
			if (
				closing ||
				!Number.isSafeInteger(input?.id) ||
				Object.keys(input).length !== 1
			)
				return reply(res, 400);
			return reply(res, (await open(input.id)) ? 204 : 409);
		}
		if (url === "/rig/pending") {
			if (method === "GET") return reply(res, 200, current());
			if (method === "DELETE") {
				const pending = current();
				if (pending && headers["idempotency-key"] !== pending.key)
					return reply(res, 409);
				try {
					records.remove(view);
				} catch (error) {
					// Unlink can succeed before its directory sync fails.
					if (pending) unsaved.set(view, pending);
					throw error;
				}
				acknowledged = pending?.key;
				if (unsaved.delete(view)) onDurable?.();
				return reply(res, 204);
			}
		}
		if (url.startsWith("/rig/")) return reply(res, 404);
		if (!url.startsWith("/api/")) return files(req, res, () => reply(res, 404));

		let body;
		if (method !== "GET" && method !== "HEAD") {
			body = await readBody(req);
			if (closing || res.destroyed) return;
			if (paused) return reply(res, 423);
			if (method === "POST" && url === "/api/command") {
				const intent = {
					body,
					revision: headers["if-match"],
					key: headers["idempotency-key"],
				};
				if (!intent.revision || !intent.key) return reply(res, 428);
				const pending = current();
				if (pending && !isDeepStrictEqual(pending, intent))
					return reply(res, 409);
				// Only an explicit acknowledgement after the client sees the reply clears this.
				if (!record(intent)) return reply(res, 507);
			}
		}
		await forward(runtime, req, res, body);
	}

	const server = http.createServer((req, res) => {
		const task = route(req, res).catch(() => {
			if (res.headersSent) res.destroy();
			else if (!res.destroyed) reply(res, 502, { error: "App request failed" });
		});
		active.add(task);
		if (
			req.method !== "GET" &&
			req.method !== "HEAD" &&
			req.url !== "/rig/open"
		) {
			writes.add(task);
			task.finally(() => writes.delete(task));
		}
		task.finally(() => active.delete(task));
	});
	const detach = runtime.attach();
	try {
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		origin = `http://127.0.0.1:${server.address().port}`;
	} catch (error) {
		server.close();
		detach();
		throw error;
	}
	return {
		origin,
		secret,
		// Read streams can remain live. Freeze admissions synchronously and
		// wait for accepted mutations before comparing the Chromium handoff.
		pause() {
			paused = true;
			visit++;
			return Promise.all(writes);
		},
		resume() {
			paused = false;
		},
		retain(intent) {
			if (!intent || intent.key === acknowledged) return;
			const existing = current();
			if (existing) {
				if (!isDeepStrictEqual(intent, existing))
					throw Error("Another app command awaits recovery");
				return;
			}
			record(intent);
		},
		close() {
			if (closing) return closing;
			closing = (async () => {
				const stopped = new Promise((resolve) => server.close(resolve));
				server.closeAllConnections();
				await stopped;
				await Promise.all(active);
				detach();
			})();
			return closing;
		},
	};
}
module.exports = { createGateway, hasPending };
