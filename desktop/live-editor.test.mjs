import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import test from "node:test";
import { expect } from "@playwright/test";
import { runnerImport } from "vite";
import { start, supervise } from "./core.cjs";
import { emptyDashboard, openRenderer } from "./renderer-fixture.mjs";

test("numbered requests share one connection and a delayed response cannot hold up a save", async (t) => {
	const profile = mkdtempSync(`${tmpdir()}/rig-frames-`);
	const { dev, ino } = statSync(profile, { bigint: true });
	const server = createServer();
	t.after(() => {
		server.close();
		rmdirSync(profile);
	});
	server.listen(`\0rig-read-${dev}-${ino}`);
	await once(server, "listening");
	const peer = once(server, "connection");
	t.mock.method(childProcess, "spawn", (_, args) => {
		assert.deepEqual(args, ["window", profile]);
		const helper = new EventEmitter();
		queueMicrotask(() => helper.emit("exit", 0));
		return helper;
	});
	const changes = [];
	const storage = start(profile, (n) => changes.push(n));
	const [remote] = await peer;
	t.after(() => remote.destroy());
	assert.equal(await storage.ready, true);
	const list = storage.request({ op: "snapshot" });
	const save = storage.request({ op: "save", page: first });
	const frame = (value) => {
		const bytes = Buffer.from(JSON.stringify(value));
		const prefix = Buffer.alloc(4);
		prefix.writeUInt32BE(bytes.length);
		return Buffer.concat([prefix, bytes]);
	};
	const expected = Buffer.concat([
		frame({ id: 1, op: "snapshot" }),
		frame({ id: 2, op: "save", page: first }),
	]);
	let received = Buffer.alloc(0);
	while (received.length < expected.length)
		received = Buffer.concat([received, (await once(remote, "data"))[0]]);
	assert.deepEqual(received, expected);
	const replies = Buffer.concat([
		frame({ changed: 5 }),
		frame({ id: 2, value: { status: "saved", revision: 2 } }),
	]);
	remote.write(replies.subarray(0, 3));
	remote.write(replies.subarray(3));
	assert.deepEqual(await save, { status: "saved", revision: 2 });
	assert.deepEqual(changes, [5]);
	remote.write(frame({ id: 1, value: "before" }));
	assert.equal(await list, "before");
	const pending = Array.from({ length: 5 }, () =>
		storage.request({ op: "snapshot" }),
	);
	const leave = {
		op: "talk",
		rig: "test",
		talk: { kind: "follow", turn: null, view: "reader" },
	};
	const cancelled = storage.request(leave);
	const sent = Buffer.concat([
		...[3, 4, 5, 6].map((id) => frame({ id, op: "snapshot" })),
		frame({ id: 8, ...leave }),
	]);
	received = Buffer.alloc(0);
	while (received.length < sent.length)
		received = Buffer.concat([received, (await once(remote, "data"))[0]]);
	assert.deepEqual(received, sent);
	remote.write(
		Buffer.concat([
			frame({ id: 8, value: true }),
			frame({ id: 3, value: true }),
		]),
	);
	assert.equal(await cancelled, true);
	assert.equal(await pending.shift(), true);
	assert.deepEqual(
		(await once(remote, "data"))[0],
		frame({ id: 7, op: "snapshot" }),
	);
	const interrupted = storage.request({ op: "save", page: second });
	const aborted = Promise.all(pending.map((call) => assert.rejects(call)));
	remote.destroy();
	await assert.rejects(interrupted);
	await aborted;
	await storage.closed;
});

test("one handshake for idle and foreground recovery, paused through close and resumed on veto", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const children = [];
	const bridge = supervise(
		"fixture",
		() => {},
		() => {
			const handshake = Promise.withResolvers();
			const exit = Promise.withResolvers();
			const child = {
				ready: handshake.promise,
				closed: exit.promise,
				attach: () => handshake.resolve(true),
				die: () => {
					handshake.resolve(false);
					exit.resolve();
				},
			};
			children.push(child);
			return child;
		},
	);
	const first = bridge.acquire();
	children[0].attach();
	assert.equal(await first, children[0]);
	children[0].die();
	await Promise.resolve();
	assert.equal(bridge.current, undefined);
	t.mock.timers.tick(100);
	const recovery = bridge.acquire();
	const second = bridge.acquire();
	assert.equal(children.length, 2);
	children[1].attach();
	assert.equal(await recovery, children[1]);
	assert.equal(await second, children[1]);
	bridge.pause();
	children[1].die();
	await Promise.resolve();
	t.mock.timers.tick(5000);
	await assert.rejects(bridge.acquire());
	assert.equal(children.length, 2);
	bridge.resume();
	for (let i = 2; i < 10; i++) {
		t.mock.timers.tick(2000);
		assert.equal(children.length, i + 1);
		children[i].die();
		await Promise.resolve();
	}
	bridge.pause();
});

const first = { id: 1, parent: null, title: "First", body: "", revision: 1 };
const second = { ...first, id: 2, title: "Second" };
function snapshot(
	sequence = 0,
	pages = [first, second],
	treeVersion = 0,
	undo = null,
) {
	return { sequence, tree: { treeVersion, undo, pages }, rows: [] };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function fixture(t, overrides = {}) {
	const {
		module: { Workspace },
	} = await runnerImport("./desktop/workspace.ts");
	const api = {
		dashboard: async () => emptyDashboard,
		onDashboard: () => () => {},
		onConnection(fn) {
			this.connection = fn;
		},
		checkpoint: async () => true,
		onChange(fn) {
			this.notify = fn;
		},
		onClose(fn) {
			this.close = fn;
		},
		list: async () => ({ ...snapshot(), drafts: [], layout: null }),
		...overrides,
	};
	const timers = [];
	globalThis.window = {
		pages: api,
		setTimeout(fn, ms) {
			if (ms === 1000) return 1000;
			timers.push({ fn, ms });
			return timers.length;
		},
	};
	t.after(() => {
		delete globalThis.window;
	});
	const workspace = new Workspace(() => {});
	await settle();
	assert.ok(workspace.loaded);
	assert.ok(workspace.navigation.dashboard);
	workspace.select(first.id);
	return {
		workspace,
		api,
		timers,
		async tick() {
			const timer = timers.shift();
			assert.ok(timer);
			timer.fn();
			await settle();
		},
	};
}

test("a later checkpoint cannot hide a save that stopped before dispatch", async (t) => {
	const {
		module: { Drafts },
	} = await runnerImport("./desktop/drafts.ts");
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const copy = Promise.withResolvers();
	const copies = [];
	const saved = [];
	globalThis.window = {
		setTimeout,
		pages: {
			async checkpoint(_id, draft) {
				copies.push(structuredClone(draft));
				return copies.length === 2 ? copy.promise : true;
			},
			async save(page) {
				saved.push(page.title);
				return { status: "saved", revision: page.revision + 1 };
			},
		},
	};
	t.after(() => {
		delete globalThis.window;
	});
	const drafts = new Drafts(
		() => {},
		() => {},
	);
	drafts.edit(first);
	t.mock.timers.tick(300);
	await settle();
	t.mock.timers.tick(1000);
	assert.deepEqual(copies, []);

	drafts.offline = true;
	drafts.edit(second);
	t.mock.timers.tick(1000);
	await settle();
	assert.equal(copies[0].latest.title, "Second");
	drafts.offline = false;
	const dispatch = drafts.flush();
	drafts.edit({ ...second, title: "Latest" });
	copy.resolve(false);
	assert.equal(await dispatch, false);
	t.mock.timers.tick(1000);
	await settle();
	assert.equal(copies[2].latest.title, "Latest");
	assert.equal(copies[2].pause, "notDispatched");
	assert.equal(drafts.failed.get(2), "notDispatched");
	assert.deepEqual(saved, ["First"]);
	drafts.retry();
	await settle();
	assert.equal(drafts.dirty, false);
	assert.deepEqual(saved, ["First", "Latest"]);
	assert.equal(copies.at(-1), null);
});

test("attach during list, coalesced changes during a read and failed snapshots retain demand", async (t) => {
	let read = Promise.withResolvers();
	let calls = 0;
	const {
		workspace: w,
		api,
		timers,
		tick,
	} = await fixture(t, {
		async list() {
			this.notify(2);
			return { ...snapshot(), drafts: [], layout: null };
		},
		snapshot() {
			calls++;
			return read.promise;
		},
	});
	await tick();
	api.notify(4);
	api.notify(5);
	assert.equal(calls, 1);
	read.resolve(snapshot(3, [second]));
	await settle();
	assert.equal(w.active.id, 1);
	read = Promise.withResolvers();
	await tick();
	read.reject(Error());
	await settle();
	assert.ok(timers[0].ms > 0 && timers[0].ms <= 2000);
	read = Promise.withResolvers();
	await tick();
	read.resolve({
		...snapshot(5, [second], 3, 1),
		rows: [{ key: "updated", nodes: [] }],
	});
	await settle();
	assert.equal(w.active.id, 2);
	assert.equal(w.conversations[0].key, "updated");
	assert.equal(w.undo, 1);
	api.notify(5);
	assert.equal(timers.length, 0);
});

test("late snapshots cannot undo a save or deletion, and edits in flight inherit only confirmed revisions", async (t) => {
	const save = Promise.withResolvers();
	let read = Promise.withResolvers();
	const writes = [];
	const {
		workspace: w,
		api,
		tick,
		timers,
	} = await fixture(t, {
		snapshot: () => read.promise,
		save(page) {
			writes.push(page);
			return writes.length === 1
				? save.promise
				: Promise.resolve({ status: "saved", revision: 9 });
		},
		change: async () => ({
			status: "changed",
			tree: snapshot(6, [second], 1, 1).tree,
		}),
	});
	api.notify(1);
	await tick();
	w.edit(1, { title: "Earlier" });
	const writing = w.drafts.flush();
	w.edit(1, { title: "Later" });
	w.select(2);
	save.resolve({ status: "saved", revision: 5 });
	await writing;
	read.resolve(snapshot(1));
	await settle();
	assert.deepEqual(
		writes.map((p) => [p.title, p.revision]),
		[
			["Earlier", 1],
			["Later", 5],
		],
	);
	assert.equal(w.pages[0].revision, 9);
	assert.equal(w.pages[0].title, "Later");
	read = Promise.withResolvers();
	// Skip the cleared autosave timer in this test clock.
	assert.equal(timers.shift().ms, 300);
	await tick();
	w.change({ kind: "delete", roots: [1], expected: [1] });
	await settle();
	read.resolve(snapshot(4));
	await settle();
	assert.deepEqual(w.pages, [second]);
});

test("an unconfirmed save stays paused after identical durable text, and Retry cannot overwrite a competing edit", async (t) => {
	const attempts = [];
	const {
		workspace: w,
		api,
		timers,
		tick,
	} = await fixture(t, {
		save: async (page) => {
			attempts.push(page);
			return attempts.length === 1
				? "unknown"
				: { status: "conflict", page: { ...first, revision: 3 } };
		},
		snapshot: async () =>
			snapshot(2, [{ ...first, title: "Local", revision: 2 }, second]),
	});
	w.edit(1, { title: "Local" });
	await tick();
	api.notify(2);
	await tick();
	assert.equal(w.drafts.failed.get(1), "unknown");
	assert.equal(timers.length, 0);
	w.edit(1, { body: "new text" });
	w.retry();
	await settle();
	assert.deepEqual(
		attempts.map((p) => p.revision),
		[1, 1],
	);
	assert.equal(w.drafts.conflicts.get(1).revision, 3);
	w.retry();
	assert.equal(attempts.length, 2);
	assert.equal(await api.close(), false);
	assert.equal(w.active.body, "new text");
});

test("failed reload or copy preserves the exact draft and leaves other saves independent", async (t) => {
	const remote = { ...first, body: "remote", revision: 2 };
	const creates = [];
	const attempts = [];
	const {
		workspace: w,
		api,
		tick,
	} = await fixture(t, {
		snapshot: async () => snapshot(1, [remote, second]),
		save: async (page) => {
			attempts.push(page);
			return page.id === 3 ? "unknown" : { status: "saved", revision: 2 };
		},
		create: async (command) => {
			creates.push(command);
			throw Error("lost receipt");
		},
	});
	const text = "  local\r\n  ✓  \n";
	api.notify(1);
	w.edit(1, { body: text });
	await tick();
	assert.equal(w.drafts.conflicts.get(1).body, "remote");
	w.select(2);
	w.edit(2, { title: "Other" });
	await w.drafts.flush();
	assert.deepEqual(
		attempts.map((p) => p.id),
		[2],
	);
	api.snapshot = async () => undefined;
	w.resolve(1, false);
	await settle();
	assert.equal(w.drafts.get(1).body, text);
	assert.equal(w.failure, "refresh");
	api.snapshot = async () =>
		snapshot(2, [remote, { ...second, title: "Other", revision: 2 }]);
	w.resolve(1, true);
	await settle();
	assert.equal(w.drafts.conflicts.get(1).body, "remote");
	assert.equal(w.drafts.get(1).body, text);
	assert.equal(await api.close(), false);
	assert.equal(creates.length, 1);
	assert.deepEqual(creates[0].copy, { title: "First", body: text });
	const changed = { ...first, id: 3, body: "Changed later", revision: 2 };
	const current = snapshot(4, [remote, second, changed], 3);
	api.snapshot = async () => current;
	api.create = async (command) => {
		creates.push(command);
		return { status: "changed", page: changed, tree: current.tree };
	};
	w.resolve(1, true);
	await settle();
	assert.equal(creates[1].treeVersion, 3);
	assert.equal(creates[1].token, creates[0].token);
	assert.equal(w.drafts.get(1).body, text);
	assert.equal(w.drafts.copy(1)?.changed, true);
	assert.equal(w.pages[2].body, "Changed later");
	assert.deepEqual(
		attempts.map((p) => p.id),
		[2],
	);
});

test("lost restore or move cannot override a newer tree, even with the same undo ID", async (t) => {
	const actions = [];
	let current = snapshot(2, [second], 2, 1);
	const { workspace: w, api } = await fixture(t, {
		list: async () => ({ ...current, drafts: [], layout: null }),
		async change(command) {
			actions.push(command);
			throw Error();
		},
		snapshot: async () => current,
	});
	w.restore();
	await settle();
	assert.equal(w.canNavigate, true);
	current = snapshot(6, [second], 6, 1);
	w.retryCommand();
	await settle();
	assert.equal(actions.length, 1);
	assert.equal(w.treeVersion, 6);
	const move = { kind: "move", roots: [2], parent: null, before: 1 };
	current = snapshot(8, [first, second], 8);
	w.change(move);
	await settle();
	assert.equal(actions[1].treeVersion, 6);
	current = snapshot(9, [second, first], 9);
	w.retryCommand();
	await settle();
	assert.equal(actions.length, 2);
	assert.deepEqual(w.pages, [second, first]);
	api.change = async (command) => {
		actions.push(command);
		return { status: "stale" };
	};
	api.snapshot = async () => undefined;
	w.change(move);
	await settle();
	assert.equal(w.failure, "refresh");
	assert.equal(w.canNavigate, true);
	api.snapshot = async () => snapshot(10, [second], 10);
	w.retry();
	await settle();
	assert.equal(w.canManage, true);
	assert.equal(actions.length, 3);
});

test("explicit retry on unchanged topology reads first and reuses the creation token", async (t) => {
	const calls = [];
	const { workspace: w } = await fixture(t, {
		async create(command) {
			calls.push(command);
			if (calls.length === 1) throw Error();
			const page = { ...first, id: 3 };
			return {
				status: "changed",
				tree: snapshot(2, [first, second, page], 1).tree,
				page,
			};
		},
		async snapshot() {
			calls.push("read");
			return snapshot();
		},
	});
	w.create(null);
	await settle();
	assert.equal(w.canManage, true);
	w.retryCommand();
	await settle();
	assert.deepEqual(calls, [calls[0], "read", "read", calls[0]]);
	assert.equal(w.active.id, 3);
});

function renderer({ first, second, dashboard }) {
	window.state = {
		sequence: 0,
		tree: { pages: [first, second], treeVersion: 1, undo: null },
		rows: [],
	};
	window.writes = [];
	window.publish = (pages) => {
		window.state.tree.pages = pages;
		window.pages.notify(++window.state.sequence);
	};
	window.pages = {
		onClose(fn) {
			this.close = fn;
		},
		onConnection(fn) {
			this.connection = fn;
		},
		checkpoint: async () => true,
		onChange(fn) {
			this.notify = fn;
		},
		list: async () => ({
			...structuredClone(window.state),
			drafts: [],
			layout: null,
		}),
		snapshot: async () => structuredClone(window.state),
		journalLinks: async () => ({ incoming: [], outgoing: [] }),
		dashboard: async () => dashboard,
		onDashboard: () => () => {},
		async save(page) {
			window.writes.push(page);
			if (window.held) return window.held.promise;
			const next = { ...page, revision: page.revision + 1 };
			window.publish(
				window.state.tree.pages.map((p) => (p.id === page.id ? next : p)),
			);
			return { status: "saved", revision: next.revision };
		},
		async create({ treeVersion, parent, copy }) {
			if (treeVersion !== window.state.tree.treeVersion)
				return { status: "stale" };
			const page = { id: 3, parent, revision: 1, ...copy };
			window.state.tree.treeVersion++;
			window.publish([...window.state.tree.pages, page]);
			return {
				status: "changed",
				tree: structuredClone(window.state.tree),
				page,
			};
		},
	};
}

test("live editor keeps focus, resets stale history and resolves hidden drafts by keyboard", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 580, height: 420 },
		renderer,
		{ first, second },
	);
	await page.locator("#page-1").click();
	const body = page.getByLabel("Markdown", { exact: true });
	const title = page.getByLabel("Node title");
	const button = (name) => page.getByRole("button", { name, exact: true });
	await body.focus();
	await page.keyboard.insertText("old");
	await expect(page.locator("footer")).toContainText("Saved");
	await page.evaluate(() =>
		window.publish([
			{
				...window.state.tree.pages[0],
				revision: 3,
				title: "Changed",
				body: "Newest",
			},
			window.state.tree.pages[1],
		]),
	);
	await expect(body).toHaveText("Newest");
	await expect(body).toBeFocused();
	await body.press("Control+z");
	await expect(body).toHaveText("Newest");
	await page.keyboard.insertText("!");
	await expect(body).toHaveText("New!est");
	await body.press("Control+z");
	await expect(body).toHaveText("Newest");
	await expect(page.locator("footer")).toContainText("Saved");
	await page.evaluate(() => {
		window.held = Promise.withResolvers();
	});
	await title.fill("  Local  ");
	await expect.poll(() => page.evaluate(() => window.writes.length)).toBe(3);
	await body.press("Control+End");
	await page.keyboard.insertText("  ✓");
	await page.locator("#page-2").click();
	await page.evaluate(() => {
		window.state.tree.treeVersion++;
		window.publish([window.state.tree.pages[1]]);
		window.held.resolve({ status: "conflict", page: null });
		delete window.held;
	});
	await expect(page.locator("#page-1")).toHaveCount(0);
	await expect(title).toHaveValue("Second");
	await expect(page.locator("#new-page")).toBeDisabled();
	assert.equal(await page.evaluate(() => window.pages.close()), false);
	await page.keyboard.press("Control+Shift+d");
	const dialog = page.getByRole("dialog", { name: "Review local draft" });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByLabel("Local title")).toHaveValue("  Local  ");
	await expect(dialog.getByLabel("Local Markdown")).toHaveValue("Newest  ✓");
	await expect(button("Keep as new node")).toBeInViewport({ ratio: 1 });
	if (process.env.RIG_EDITOR_SHOT)
		await page.screenshot({ path: process.env.RIG_EDITOR_SHOT });
	await button("Keep as new node").press("Enter");
	await expect(title).toHaveValue("  Local  ");
	await expect(body).toHaveText("Newest  ✓");
	await expect(page.locator("footer")).toContainText("Saved");
	assert.deepEqual(await page.evaluate(() => window.state.tree.pages.at(-1)), {
		id: 3,
		parent: null,
		title: "  Local  ",
		body: "Newest  ✓",
		revision: 1,
	});
	await title.fill("discard");
	await page.evaluate(() =>
		window.publish([
			window.state.tree.pages[0],
			{
				...window.state.tree.pages[1],
				title: "Remote",
				revision: 3,
				body: "Durable",
			},
		]),
	);
	await expect(
		page.getByRole("button", { name: /Review drafts/ }),
	).toBeVisible();
	await expect(title).toHaveValue("discard");
	await page.getByRole("button", { name: /Review drafts/ }).click();
	await button("Discard and reload").click();
	await expect(title).toHaveValue("Remote");
	await expect(body).toHaveText("Durable");
	await body.press("Control+z");
	await expect(body).toHaveText("Durable");
	assert.equal(await page.evaluate(() => window.writes.length), 3);
	await title.press("Home");
	await title.press("ArrowRight");
	await page.evaluate(() =>
		window.publish([
			window.state.tree.pages[0],
			{ ...window.state.tree.pages[1], title: "Updated", revision: 4 },
		]),
	);
	await expect(title).toHaveValue("Updated");
	assert.equal(await title.evaluate((el) => el.selectionStart), 1);
	await body.press("Control+End");
	await page.locator("#page-2").click();
	await page.evaluate(() =>
		window.publish([
			window.state.tree.pages[0],
			{
				...window.state.tree.pages[1],
				title: "Moved on",
				revision: 5,
				body: "Durable plus",
			},
		]),
	);
	await expect(page.locator("#page-3")).toHaveText("Moved on");
	await page.locator("#page-3").click();
	await body.focus();
	await page.keyboard.insertText("!");
	await expect(body).toHaveText("Durable! plus");
	assert.deepEqual(errors, []);
});

for (const cached of [true, false])
	test(`adopting a newer matching revision resets ${cached ? "cached" : "active"} history without losing typing`, async (t) => {
		const { page, errors } = await openRenderer(
			t,
			{ width: 850, height: 600 },
			renderer,
			{ first, second },
		);
		await page.locator("#page-1").click();
		const body = page.getByLabel("Markdown", { exact: true });
		await body.focus();
		await page.keyboard.insertText("Keep");
		await expect(page.locator("footer")).toContainText("Saved");
		await page.evaluate(() => {
			window.held = Promise.withResolvers();
		});
		await page.getByLabel("Node title").fill("Equal");
		await expect.poll(() => page.evaluate(() => window.writes.length)).toBe(2);
		await body.press("Control+End");
		await page.keyboard.insertText(" typing");
		if (cached) await page.locator("#page-2").click();
		await page.evaluate(() => {
			window.publish([
				{ ...window.writes.at(-1), revision: 3 },
				window.state.tree.pages[1],
			]);
			window.held.resolve({ status: "saved", revision: 3, adopted: true });
			delete window.held;
		});
		await expect(page.locator("footer")).toContainText("Saved");
		if (cached) await page.locator("#page-1").click();
		await expect(body).toHaveText("Keep typing");
		assert.equal(await page.evaluate(() => window.writes.at(-1).revision), 3);
		await body.press("Control+z");
		await body.press("Control+y");
		await expect(body).toHaveText("Keep typing");
		await body.press("Control+z");
		await expect(body).toHaveText("Keep typing");
		assert.deepEqual(errors, []);
	});

test("a lost Remove reply stays unconfirmed when a claim won the race", async (t) => {
	const {
		module: { Writer },
	} = await runnerImport("./desktop/writing/session.ts");
	const snapshot = {
		draft: "Keep this",
		current: true,
		messages: [{ requestId: "one" }],
	};
	globalThis.window = {
		pages: {
			async act(_, request) {
				if (request.kind === "unsend") {
					snapshot.messages = [];
					return undefined;
				}
				return { outcome: "applied", snapshot: structuredClone(snapshot) };
			},
		},
	};
	t.after(() => {
		delete globalThis.window;
	});
	const writer = new Writer("chat");
	await writer.read();
	writer.act({ kind: "unsend", request: "one" });
	await writer.read();
	assert.match(writer.removalWarning, /Removal unconfirmed/);
	assert.equal(writer.draft, "Keep this");
});

test("See retries a silent outage and ignores an earlier connection's reply", async (t) => {
	const delayed = Promise.withResolvers();
	const listeners = new Set();
	const saved = { rows: [], checkedIds: ["1"] };
	const fresh = { rows: [], checkedIds: ["2"] };
	const reads = [undefined, saved, delayed.promise, fresh];
	const { workspace, api, tick } = await fixture(t, {
		onDashboard: (fn) => {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		dashboard: async () => reads.shift(),
	});
	const see = workspace.see;
	assert.equal(see.available, false);
	await tick();
	assert.equal(see.snapshot, saved);
	for (const dirty of listeners) dirty();
	api.connection(false);
	assert.equal(see.available, false);
	assert.equal(see.snapshot, saved);
	assert.equal(listeners.size, 0);
	api.connection(true);
	await settle();
	assert.equal(see.available, true);
	assert.equal(see.snapshot, fresh);
	delayed.resolve(saved);
	await settle();
	assert.equal(see.snapshot, fresh);
	assert.equal(listeners.size, 1);
	assert.equal(reads.length, 0);
});

test("a first link replaces launch placement but keeps manual picks after reload", async () => {
	const {
		module: { choice, membership },
	} = await runnerImport("./desktop/frame/spaces.ts");
	const choices = [
		choice("All", "All"),
		{ ...choice("a", "Launch"), started: ["chat"] },
		choice("b", "Branch", ["1"]),
		{ ...choice("c", "Explicit"), chats: ["chat"] },
	];
	const node = { id: "1", name: "Published", parent: null, tasks: 0 };
	const counts = (nodes, saved = choices) =>
		membership(
			[{ id: "chat", name: "Pilot", nodes, section: "Your turn" }],
			[node],
			saved,
		).map((s) => [s.members.size, s.needs]);
	const yes = [1, 1],
		no = [0, 0];
	assert.deepEqual(counts([]), [yes, yes, no, yes]);
	for (const saved of [choices, JSON.parse(JSON.stringify(choices))])
		assert.deepEqual(counts([[node]], saved), [yes, no, yes, yes]);
});

function paneFixture(t, indirect = false, search = false) {
	return openRenderer(
		t,
		{ width: 1280, height: 800 },
		({ first, second, dashboard, indirect, search }) => {
			const rows = ["North", "South"].map((name, i) => ({
				key: name,
				name,
				provider: "codex",
				number: i + 1,
				nodes: indirect ? (i === 0 ? [1, 2] : [2]) : [1],
				bound: true,
				cwd: "/",
				profile: "Local",
			}));
			let layout = null;
			if (search) {
				const view = { tabs: [1], selected: 1, collapsed: [] };
				const space = (id, root) => ({
					view,
					choice: { id, name: id, roots: [root], pins: [], chats: [] },
				});
				layout = {
					...view,
					currentSpace: "Quiet",
					spaces: [space("Quiet", "1"), space("Coast", "2")],
				};
				rows[0].nodes = [2];
				rows[1].nodes = [2];
				rows[1].name = "South coast";
				rows.push(
					...["Unconfirmed", "Put away", "Coastal terminal"].map((name, i) => ({
						...rows[0],
						key: `key${i}`,
						number: i + 3,
						nodes: [i === 1 ? 99 : 2],
						name,
						provider: i === 2 ? "claude" : "codex",
						bound: i === 2,
					})),
				);
				dashboard.rows = rows.slice(0, 2).map((r, i) => ({
					id: String(r.number),
					name: r.name,
					agent: "codex",
					section: i ? "Done recently" : "Your turn",
					activity: i ? "Done" : "Finished",
					reason: "Finished",
					nodes: [],
					watches: [],
					mail: [],
					since: null,
					watch: "current",
					turn: "a",
					history: "1",
					action: null,
				}));
				dashboard.checked = dashboard.total = 2;
				dashboard.checkedIds = ["1", "2"];
				window.actions = [];
			}
			const feeds = new Map(),
				listeners = new Set();
			window.delta = (id, delta) => {
				for (const listener of listeners)
					listener({ view: feeds.get(id), item: id, delta });
			};
			window.feeds = () => [...feeds];
			window.pages = {
				conversation: async (request) => {
					window.actions.push(request);
					return { message: `Refused ${request.key}` };
				},
				onConnection() {},
				onChange(listener) {
					window.publishLink = () => {
						rows[1].nodes.push(1);
						listener(1);
					};
				},
				snapshot: async () => ({ ...(await window.pages.list()), sequence: 1 }),
				remember: async () => window.gate?.promise,
				checkpoint: async () => true,
				save: async (page) => {
					await window.gate?.promise;
					window.saved = page;
					return { status: "saved", revision: 2 };
				},
				onClose() {},
				onDashboard: () => () => {},
				dashboard: async () => dashboard,
				list: async () => ({
					sequence: 0,
					tree: { pages: [first, second], treeVersion: 1, undo: null },
					rows,
					drafts: [],
					layout,
				}),
				journalLinks: async () => ({ incoming: [], outgoing: [] }),
				act: async (id) => ({
					snapshot: {
						current: true,
						change: "1",
						draft: id,
						requests: [],
						attempts: [],
					},
				}),
				onTalk: (cb) => {
					listeners.add(cb);
					return () => listeners.delete(cb);
				},
				talk: async (id, q) => {
					if (q.kind === "page")
						return {
							turns: [{ id, items: [] }],
							users: [],
							before: null,
							revision: "1",
							running: id,
						};
					if (q.turn) feeds.set(id, q.view);
					else feeds.delete(id);
					return true;
				},
			};
		},
		{ first, second, indirect, search },
	);
}
test("folding a second live reader leaves the middle feed and draft intact", async (t) => {
	const { page, errors } = await paneFixture(t);
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	await page
		.getByRole("button", { name: "Open in middle", exact: true })
		.click();
	const right = page.locator(".companions");
	await right.getByRole("button", { name: "First", exact: true }).click();
	await right.locator(".neighbors button").getByText("South").click();
	const middle = page.locator(".document");
	await expect.poll(() => page.evaluate(() => window.feeds().length)).toBe(2);
	await page.evaluate(() => {
		window.delta("North", "Walk north");
		window.delta("South", "Head south");
	});
	await expect(right).toContainText("Head south");
	await expect(middle).toContainText("Walk north");
	await expect(middle).not.toContainText("Head south");
	const original = await page.evaluate(() =>
		window.feeds().find(([name]) => name === "North"),
	);
	await right.getByRole("button", { name: "South", exact: true }).click();
	await expect
		.poll(() => page.evaluate(() => window.feeds()))
		.toEqual([original]);
	await page.evaluate(() => window.delta("North", " to the hill"));
	await expect(middle).toContainText("Walk north to the hill");
	await expect(middle.getByRole("textbox", { name: "Message" })).toHaveValue(
		"North",
	);
	assert.deepEqual(errors, []);
});

test("undo during slow creation survives the autosave deadline", async (t) => {
	const { page, errors } = await paneFixture(t);
	await page.locator("#page-1").click();
	await page.evaluate(async () => {
		const { tree } = await window.pages.list();
		window.createGate = Promise.withResolvers();
		window.saveGate = Promise.withResolvers();
		window.pages.create = async () => {
			window.creating = true;
			await window.createGate.promise;
			const child = { ...tree.pages[0], id: 3, parent: 1, title: "Child" };
			tree.pages.push(child);
			return { status: "changed", tree: structuredClone(tree), page: child };
		};
		window.pages.checkpoint = async (_, draft) => {
			window.copy = draft?.latest.body;
			return true;
		};
		window.pages.save = async (snapshot) => {
			await window.saveGate.promise;
			tree.pages[0].body = snapshot.body;
			return { status: "saved", revision: ++tree.pages[0].revision };
		};
	});
	await page.locator("#page-1").hover();
	await page.getByRole("button", { name: "Add child to First" }).click();
	await expect.poll(() => page.evaluate(() => window.creating)).toBe(true);
	await page.locator(".cm-content").focus();
	await page.keyboard.type("X");
	await expect.poll(() => page.evaluate(() => window.copy)).toBe("X");
	await page.keyboard.press("Backspace");
	await page.evaluate(() => window.createGate.resolve());
	await expect(page.locator("#page-3")).toBeVisible();
	await page.evaluate(() => window.saveGate.resolve());
	await expect(page.locator("footer output")).toHaveText("Saved");
	await page.locator("#page-1").click();
	assert.equal(
		await page.evaluate(
			async () => (await window.pages.list()).tree.pages[0].body,
		),
		"",
	);
	assert.deepEqual(errors, []);
});

test("a slow pin save keeps every keystroke in the right editor without selecting a branch", async (t) => {
	const { page, errors } = await paneFixture(t);
	const row = page.locator("#page-1");
	await row.click();
	await page.locator(".session-open").first().click();
	await page
		.getByRole("button", { name: "Open in middle", exact: true })
		.click();
	const right = page.locator(".companions");
	await right.getByRole("button", { name: "First", exact: true }).click();
	const body = right.locator(".cm-content");
	await body.focus();
	await page.evaluate(() => {
		window.gate = Promise.withResolvers();
		window.pages.remember = () => {
			window.pinning = true;
			setTimeout(() => {
				window.pinning = false;
				window.gate.resolve();
			}, 2000);
			return window.gate.promise;
		};
	});
	await right.locator(".page-heading").hover();
	await right
		.locator(".page-heading")
		.getByRole("button", { name: "Pin First" })
		.click();
	const text = "0123456789".repeat(2);
	await page.keyboard.type(text);
	assert.equal(await page.evaluate(() => window.pinning), true);
	await expect(body).toHaveText(text, { timeout: 1000 });
	await expect.poll(() => page.evaluate(() => window.saved?.body)).toBe(text);
	await page.locator("#page-2").click();
	const stripe = () =>
		row.evaluate(
			(el) => getComputedStyle(el.parentElement, "::before").content,
		);
	assert.equal(await stripe(), "none");
	await row.click({ modifiers: ["Control"] });
	assert.notEqual(await stripe(), "none");
	assert.deepEqual(errors, []);
});

test("a new link keeps the open chat visible once and folding it reveals Hold", async (t) => {
	const { page, errors } = await paneFixture(t, true);
	await page.locator("#page-1").click();
	await page.locator(".session-open").click();
	await page.locator(".neighbors button").getByText("Second").click();
	const right = page.locator(".companions");
	await right.locator(".neighbors button").getByText("South").click();
	await right.locator(".companion-heading").first().hover();
	await right.getByRole("button", { name: "Hold South" }).click();
	await expect(page.locator(".stage")).not.toHaveAttribute("inert", "");
	await page.evaluate(() => window.publishLink());
	await expect(
		right.locator(".companion-heading").filter({ hasText: "South" }),
	).toHaveCount(0);
	await expect(page.locator(".chat")).toHaveCount(1);
	await expect(page.locator(".here .composer textarea")).toHaveValue("South");
	await page.locator(".session-open[aria-expanded=true]").click();
	await expect(page.locator(".held .composer textarea")).toHaveValue("South");
	assert.deepEqual(errors, []);
});

test("Undo restores a named tab in place, stays in the current editor and expires after eight seconds", async (t) => {
	const { page, errors } = await paneFixture(t);
	await page.locator("#page-1").click();
	await page.getByRole("tab", { name: "First" }).dblclick();
	const name = page.getByLabel("Tab name", { exact: true });
	await name.fill("Map");
	await name.press("Enter");
	await page.locator("#page-2").click();
	await page.clock.install();
	const close = page.getByRole("button", { name: "Close Map", exact: true });
	const undo = page.getByRole("button", { name: "Undo", exact: true });
	await close.click();
	await page.clock.fastForward(7000);
	await undo.click();
	await expect(page.getByRole("tab")).toHaveText(["Map", "Second"]);
	await expect(page.getByRole("tab", { selected: true })).toHaveText("Second");
	await close.click();
	await page.clock.fastForward(8000);
	await expect(undo).toHaveCount(0);
	await expect(page.getByRole("tab")).toHaveText(["Second"]);
	assert.deepEqual(errors, []);
});

test("Go to anything includes Done, uncertain launches and terminals outside a space", async (t) => {
	const { page, errors } = await paneFixture(t, false, true);
	const dialog = page.getByRole("dialog");
	const query = dialog.getByRole("textbox");
	const hits = dialog.locator(".matches button");
	const open = () => page.keyboard.press("Control+k");
	await expect(page.locator(".frame-brand")).toContainText("Quiet");
	await page.getByRole("button", { name: "Go to anything (+)" }).click();
	await expect(hits.locator(".hit-title")).toHaveText([
		"All of this computer",
		"Coast",
		"Quiet",
	]);
	await query.fill("#2");
	await expect(hits.locator(".hit-title")).toHaveText([
		"South coast",
		"Second",
	]);
	await query.fill("coa SOU");
	await expect(hits).toHaveCount(1);
	await query.press("Enter");
	await expect(page.getByRole("tab", { selected: true })).toHaveText(
		"South coast",
	);
	await expect(page.locator(".frame-brand")).toContainText("Quiet");
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.locator("#page-1")).toHaveAttribute("aria-current", "page");
	for (const [i, name] of ["Unconfirmed", "Put away"].entries()) {
		await open();
		await query.fill(name);
		await expect(hits).toContainText(["Check launch"]);
		await query.press("Enter");
		await expect(page.locator(".jump-notice")).toContainText(`Refused key${i}`);
		await page.getByRole("button", { name: "Dismiss" }).click();
		await expect(page.locator(".frame-brand")).toContainText("Quiet");
	}
	assert.deepEqual(
		await page.evaluate(() => window.actions),
		[0, 1].map((i) => ({
			action: "check",
			key: `key${i}`,
			page: 1,
		})),
	);
	await open();
	await query.press("ArrowDown");
	await query.press("Enter");
	await expect(page.locator(".frame-brand")).toContainText("Coast");
	assert.deepEqual(errors, []);
});

test("Go to anything keeps spaces ahead of terminal prefixes", async (t) => {
	const { page } = await paneFixture(t, false, true);
	await expect(page.locator(".frame-brand")).toContainText("Quiet");
	await page.keyboard.press("Control+k");
	const query = page.locator(".finder input");
	await query.fill("coast");
	await expect(page.locator(".matches .hit-title")).toHaveText([
		"Coast",
		"Coastal terminal",
		"South coast",
	]);
	await query.press("Enter");
	await expect(page.locator(".frame-brand")).toContainText("Coast");
	assert.deepEqual(await page.evaluate(() => window.actions), []);
});
test("Go to anything checks the same key after the last node disappears", async (t) => {
	const { page } = await paneFixture(t, false, true);
	await page
		.getByRole("button", { name: "All of this computer", exact: true })
		.click();
	await expect(page.locator("#page-1")).toHaveAttribute("aria-current", "page");
	await page.evaluate(() => {
		const snapshot = window.pages.snapshot;
		window.pages.snapshot = async () => ({
			...(await snapshot()),
			tree: { pages: [], treeVersion: 2, undo: null },
		});
		window.publishLink();
	});
	await expect(page.locator("#page-1")).toHaveCount(0);
	for (const [name, key] of [["Unconfirmed", "key0"]]) {
		await page.keyboard.press("Control+k");
		const query = page.locator(".finder input");
		await query.fill(name);
		await query.press("Enter");
		await expect(page.locator(".jump-notice")).toContainText(`Refused ${key}`);
		await page.getByRole("button", { name: "Dismiss" }).click();
	}
	await page.keyboard.press("Control+k");
	await page.locator(".finder input").fill("Terminal");
	await page.locator(".finder input").press("Enter");
	await expect(page.locator(".chat")).toBeVisible();
	assert.deepEqual(await page.evaluate(() => window.actions), [
		{ action: "check", key: "key0", page: null },
	]);
});
