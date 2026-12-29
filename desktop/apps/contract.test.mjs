import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createGateway } from "./gateway.cjs";
import { createRuntime } from "./runtime.cjs";

test("two real counter views race, restart and recover the winning receipt without changing a second instance", async (t) => {
	const root = mkdtempSync("/tmp/rig-contract-");
	const bundle = join(import.meta.dirname, "../../examples/apps/counter");
	const guests = [],
		instances = [];
	t.after(async () => {
		for (const g of guests) await g.close();
		for (const instance of instances) await instance.close();
		rmSync(root, { recursive: true, force: true });
	});
	async function start(id) {
		const runtime = await createRuntime({ root, bundle, id });
		instances.push(runtime);
		return runtime;
	}
	async function connect(runtime, view) {
		const g = await createGateway({
			root: join(root, "pending", runtime === second ? "b" : "a"),
			view,
			runtime,
		});
		guests.push(g);
		return {
			close: g.close,
			request: (path, method = "GET", body, headers = {}) =>
				fetch(g.origin + path, {
					method,
					body,
					headers: { "x-rig-view": g.secret, ...headers },
				}),
		};
	}
	const first = await start("one"),
		second = await start("two");
	const pair = await Promise.all(
		["left", "right"].map((view) => connect(first, view)),
	);
	const commands = [1, -1].map((delta) => ({
		body: JSON.stringify({ delta }),
		headers: {
			"content-type": "application/json",
			"idempotency-key": crypto.randomUUID(),
			"if-match": '"0"',
		},
	}));
	function send(g, { body, headers }) {
		return g.request("/api/command", "POST", body, headers);
	}
	const results = await Promise.all(pair.map((g, i) => send(g, commands[i])));
	assert.deepEqual(results.map((r) => r.status).sort(), [200, 412]);
	const winner = results.findIndex((r) => r.ok);
	const state = await results[winner].json();
	assert.deepEqual(state, { count: winner ? -1 : 1, revision: 1 });
	for (const g of pair) await g.close();
	await first.close();
	const fresh = await connect(await start("one"), winner ? "right" : "left");
	const pending = await (await fresh.request("/rig/pending")).json();
	assert.equal(pending.key, commands[winner].headers["idempotency-key"]);
	assert.deepEqual(await (await send(fresh, commands[winner])).json(), state);
	assert.deepEqual(await (await fresh.request("/api/state")).json(), state);
	const other = await connect(second, "left");
	assert.deepEqual(await (await other.request("/api/state")).json(), {
		count: 0,
		revision: 0,
	});
});
