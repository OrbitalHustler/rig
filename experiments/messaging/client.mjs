import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer } from "node:net";

assert.equal(process.env.RIG_FIXTURE, "messaging");
assert.equal(process.cwd(), "/fixture/work");
export const home = "/fixture/.codex";
// Node WebSocket needs TCP. Relay bytes inside the private network namespace.
const relay = createServer((s) => {
	const peer = connect(`${home}/app-server-control/app-server-control.sock`);
	s.pipe(peer).pipe(s);
	s.on("error", () => peer.destroy());
	peer.on("error", () => s.destroy());
}).listen(0, "127.0.0.1");
await once(relay, "listening");

export async function client(experimentalApi = true) {
	const ws = new WebSocket(`ws://127.0.0.1:${relay.address().port}`);
	await once(ws, "open");
	let seq = 0;
	const pending = new Map();
	ws.onclose = () => {
		for (const p of pending.values()) p.reject(Error("disconnected"));
	};
	ws.onmessage = ({ data }) => {
		const { id, result, error, method, params } = JSON.parse(data);
		if (id !== undefined) {
			// Fault injection at the receiving boundary, before the CLI sees the result.
			if (process.argv[2] === "drop" && result?.queuedSubmission)
				process.exit(75);
			const { resolve, reject } = pending.get(id);
			pending.delete(id);
			if (error) reject(Error(JSON.stringify(error)));
			else resolve(result);
		} else if (
			["turn/started", "turn/completed", "thread/queue/changed"].includes(
				method,
			)
		)
			console.error(method, params.turn?.status, params.turn?.id);
	};
	function call(method, params) {
		const id = ++seq;
		const p = Promise.withResolvers();
		pending.set(id, p);
		ws.send(JSON.stringify({ method, id, params }));
		return p.promise;
	}
	const init = await call("initialize", {
		clientInfo: { name: "probe", version: "1" },
		capabilities: { experimentalApi },
	});
	assert.equal(init.codexHome, home);
	ws.send(JSON.stringify({ method: "initialized" }));
	return { call, close: () => ws.close() };
}
