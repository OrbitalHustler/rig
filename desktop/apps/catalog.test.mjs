import assert from "node:assert/strict";
import test from "node:test";
import catalog from "./catalog.cjs";

function setup({
	apply = async () => {},
	finish = () => {},
	list = () => {},
} = {}) {
	const data = {
		generation: "g",
		releases: [
			{ id: "board", name: "Board", version: "1", approved: false },
			{ id: "board", name: "Board", version: "2", approved: false },
		],
		instances: [],
		pending: [
			{
				kind: "attach",
				requestId: "one",
				id: "work",
				node: 1,
				app: "board",
				version: "1",
				default: "app",
				revision: 0,
			},
		],
	};
	const calls = [];
	const adapter = catalog({
		directory: "/profile",
		closing: () => false,
		changed: () => {},
		start(root) {
			assert.equal(root, "/profile/apps/g");
			return {
				reconcile(entries) {
					calls.push(["reconcile", entries]);
				},
				async apply(change, entry) {
					calls.push(["apply", entry]);
					await apply(change, entry);
				},
			};
		},
		async request(op) {
			calls.push(["request", op.action]);
			assert.equal(op.op, "app");
			switch (op.action) {
				case "list":
					await list();
					return structuredClone(data);
				case "approve":
					data.releases.find((r) => r.version === op.version).approved = true;
					break;
				case "finish": {
					finish(op);
					const pending = data.pending.find(
						(p) => p.requestId === op.requestId,
					);
					assert.ok(pending);
					if (!op.error) data.instances.push({ ...pending, attached: true });
					data.pending = data.pending.filter((p) => p !== pending);
					break;
				}
				default:
					assert.fail(op.action);
			}
		},
	});
	return { data, adapter, calls };
}

const approve = { action: "approve", app: "board", version: "1" };
test("an unapproved CLI attachment waits for exact approval, including after a cold catalog read", async () => {
	const { adapter, data, calls } = setup();
	await adapter.sync();
	assert.equal(data.pending.length, 1);
	assert.deepEqual(calls, [
		["request", "list"],
		["reconcile", []],
	]);
	assert.deepEqual(await adapter.manage(approve), {});
	assert.deepEqual(calls.find(([k]) => k === "apply")[1].bundles, [
		"/profile/apps/g/versions/board/1",
	]);
	assert.equal(adapter.read().instances[0].id, "work");
	assert.equal(adapter.read().pending.length, 0);
});

test("refusing a pending install never launches it", async () => {
	const { adapter, data, calls } = setup();
	await adapter.sync();
	await adapter.manage({ action: "reject", requestId: "one" });
	assert.deepEqual(data.pending, []);
	assert.equal(
		calls.some(([k]) => k === "apply"),
		false,
	);
});

test("a failed pin sync leaves a pending request fenced until restart", async () => {
	const { adapter, data, calls } = setup({
		apply() {
			throw Object.assign(Error("sync"), { uncertain: true });
		},
	});
	await adapter.sync();
	assert.match((await adapter.manage(approve)).error, /Restart/);
	await adapter.sync();
	assert.equal(calls.filter(([k]) => k === "apply").length, 1);
	assert.equal(data.pending.length, 1);
	assert.match(adapter.read().error, /Restart/);
});

test("a lost finish reply cannot turn an approved operation into a user rejection", async () => {
	let offline = false;
	const lost = Promise.withResolvers();
	const { adapter, data } = setup({
		finish() {
			offline = true;
			throw Error("disconnect");
		},
		list() {
			if (offline) {
				lost.resolve();
				throw Error("disconnect");
			}
		},
	});
	await adapter.sync();
	assert.ok((await adapter.manage(approve)).error);
	await lost.promise;
	offline = false;
	assert.match(
		(await adapter.manage({ action: "reject", requestId: "one" })).error,
		/already handled/,
	);
	assert.equal(data.pending.length, 1);
});

test("a lost acknowledgement retries the same decision without a second host operation", async () => {
	let attempts = 0;
	const { adapter, calls } = setup({
		finish(op) {
			assert.equal(op.requestId, "one");
			if (!attempts++) throw Error("lost reply");
		},
	});
	await adapter.sync();
	assert.ok((await adapter.manage(approve)).error);
	await adapter.sync();
	assert.equal(attempts, 2);
	assert.equal(calls.filter(([k]) => k === "apply").length, 1);
	assert.equal(adapter.read().instances[0].id, "work");
});

test("a second node arriving during a switch is reconciled after that switch", async () => {
	const started = Promise.withResolvers();
	const finish = Promise.withResolvers();
	const { data, adapter } = setup({
		async apply(change) {
			if (change.node === 1) {
				started.resolve();
				await finish.promise;
			}
		},
	});
	data.releases[0].approved = true;
	const initial = adapter.sync();
	await started.promise;
	data.pending.push({
		...data.pending[0],
		node: 2,
		id: "kitchen",
		requestId: "two",
	});
	const update = adapter.sync();
	finish.resolve();
	await Promise.all([initial, update]);
	assert.deepEqual(
		adapter.read().instances.map((i) => i.id),
		["work", "kitchen"],
	);
});

test("the desktop only forwards well-formed management decisions for listed releases", async () => {
	const { adapter, data, calls } = setup();
	await adapter.sync();
	assert.ok((await adapter.manage({ ...approve, version: 7 })).error);
	assert.ok(
		(await adapter.manage({ action: "finish", requestId: "one" })).error,
	);
	assert.ok(
		(
			await adapter.manage({
				...approve,
				action: "request",
				kind: "unexpected",
				revision: 0,
				node: 1,
			})
		).error,
	);
	assert.equal(data.pending.length, 1);
	assert.equal(data.releases[0].approved, false);
	assert.deepEqual(
		calls.filter(([k, a]) => k === "request" && a !== "list"),
		[],
	);
});

test("startup and the first settled node do not wait for a slow second switch", async () => {
	const slow = Promise.withResolvers(),
		release = Promise.withResolvers();
	const { data, adapter } = setup({
		async apply(change) {
			if (change.node === 2) {
				slow.resolve();
				await release.promise;
			}
		},
	});
	data.releases[0].approved = true;
	data.pending.push({
		...data.pending[0],
		node: 2,
		id: "kitchen",
		requestId: "two",
	});
	const loaded = adapter.initialize(structuredClone(data));
	await loaded;
	await slow.promise;
	try {
		assert.equal(adapter.read().instances[0].id, "work");
		assert.equal(adapter.read().pending[0].id, "kitchen");
	} finally {
		release.resolve();
	}
	await adapter.sync();
	assert.equal(adapter.read().instances.length, 2);
});

test("a refused finish keeps only the affected instance suspended until acknowledgement", async () => {
	let blocked = true;
	const { data, adapter, calls } = setup({
		finish() {
			if (blocked) throw Error("database busy");
		},
	});
	data.releases[0].approved = true;
	await adapter.sync();
	assert.deepEqual(adapter.read().suspended, [1]);
	assert.match(adapter.read().error, /confirm/i);
	blocked = false;
	await adapter.sync();
	assert.equal(adapter.read().error, undefined);
	assert.equal(adapter.read().pending.length, 0);
	assert.equal(calls.filter(([k]) => k === "apply").length, 1);
});
