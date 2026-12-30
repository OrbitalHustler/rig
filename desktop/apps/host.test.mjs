import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { fixtureRequest } from "../fixture-pages.mjs";
import { appDesktop, guest, otherWindow, selectDocument } from "./fixture.mjs";

function fixture(t) {
	const dir = mkdtempSync("/tmp/rig-bundle-");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const bundles = ["1.0.0", "1.1.0"].map((version) => {
		const root = join(dir, version);
		mkdirSync(join(root, "frontend"), { recursive: true });
		writeFileSync(
			join(root, "rig.json"),
			JSON.stringify({ id: "sample", version, format: 1 }),
		);
		writeFileSync(
			join(root, "frontend/index.html"),
			`<body style="background:#243;color:white">Release ${version}<button>Demo</button></body>`,
		);
		return root;
	});
	return appDesktop(
		t,
		[
			[1, "a", "Lake", `${"Wave\n".repeat(200)}Final wave`, null],
			[2, "b", "Sea", "Blue", null],
			[3, "c", "Beach", "Sand", 1],
			[4, "d", "Pier", "Wood", 3],
		],
		[1, 2].map((node) => ({
			node,
			name: "Sample",
			id: `sample-${node}`,
			default: "app",
			bundles,
		})),
	);
}

const version = (w) => w.getByLabel("App version");
const button = (w, name) => w.getByRole("button", { name, exact: true });
const notes = (w) => selectDocument(w, "Note");
const node = (w, id) => w.locator(`#page-${id}`).click();

async function loaded(d, w, release = "1.0.0") {
	await expect(version(w)).toHaveValue(release);
	await expect.poll(async () => !!(await guest(d, w))).toBe(true);
	const app = await guest(d, w);
	app.setDefaultTimeout(4000);
	return app;
}

async function revoked(page) {
	await expect.poll(() => page.isClosed()).toBe(true);
	await assert.rejects(fetch(`${page.url()}rig/children`));
}

async function checkOverlays(w, win) {
	const visible = () =>
		win.evaluate((w) => w.contentView.children[0]?.getVisible());
	await button(w, "Rig windows").click();
	await expect.poll(visible).toBe(false);
	await w.keyboard.press("Escape");
	await expect.poll(visible).toBe(true);
	await selectDocument(w, "Sample");
	await win.evaluate((w) => {
		const guest = w.contentView.children[0].webContents;
		guest.sendInputEvent({
			type: "keyDown",
			keyCode: "K",
			modifiers: ["control"],
		});
		guest.sendInputEvent({
			type: "keyUp",
			keyCode: "K",
			modifiers: ["control"],
		});
	});
	await expect(w.getByRole("dialog")).toBeVisible();
	await expect.poll(visible).toBe(false);
	await w.keyboard.press("Escape");
	await expect.poll(visible).toBe(true);
}

test("native guest tracks the document, menus, shortcuts and crash recovery without losing Notes", async (t) => {
	const d = fixture(t);
	const w = await d.launch();
	await node(w, 1);
	const initial = await loaded(d, w);
	await expect(initial.locator("body")).toContainText("Release 1.0.0");
	assert.deepEqual(
		await initial.evaluate(() => [
			typeof window.pages,
			typeof window.localApps,
			typeof window.require,
			typeof window.process,
		]),
		Array(4).fill("undefined"),
	);
	assert.equal((await fetch(`${initial.url()}rig/children`)).status, 403);
	assert.equal(
		await initial.evaluate(() => window.open("about:blank") === null),
		true,
	);
	const win = await d.native(w);
	for (const [width, height] of [
		[850, 670],
		[1120, 760],
	]) {
		await d.resize(width, height);
		const slot = await w.locator(".app-slot").boundingBox();
		await expect
			.poll(() => win.evaluate((w) => w.contentView.children[0].getBounds()))
			.toEqual({
				x: Math.ceil(slot.x),
				y: Math.ceil(slot.y),
				width: Math.floor(slot.x + slot.width) - Math.ceil(slot.x),
				height: Math.floor(slot.y + slot.height) - Math.ceil(slot.y),
			});
	}
	await checkOverlays(w, win);
	await notes(w);
	await revoked(initial);
	await expect(d.body()).toBeFocused();
	await d.body().press("Control+End");
	await w.keyboard.press("Shift+Home");
	const offset = () => w.locator(".cm-scroller").evaluate((e) => e.scrollTop);
	await expect.poll(offset).toBeGreaterThan(1000);
	const bottom = await offset();
	const checkNotes = async () => {
		await notes(w);
		await expect(d.body()).toBeFocused();
		await expect.poll(offset).toBe(bottom);
		await expect
			.poll(() =>
				w.evaluate(() => {
					const s = getSelection();
					return [s.toString(), s.direction];
				}),
			)
			.toEqual(["Final wave", "backward"]);
	};
	async function crash() {
		await selectDocument(w, "Sample");
		const app = await loaded(d, w);
		await win.evaluate((w) => {
			const pid = w.contentView.children[0].webContents.getOSProcessId();
			if (pid <= 1 || pid === w.webContents.getOSProcessId())
				throw Error("Expected a dedicated guest process");
			process.kill(pid, "SIGKILL");
		});
		await expect(w.getByRole("alert")).toContainText("App unavailable");
		await revoked(app);
	}
	await crash();
	await checkNotes();
	await crash();
	await button(w, "Retry").click();
	await loaded(d, w);
	await checkNotes();
	await d.shot("notes");

	await selectDocument(w, "Sample");
	const original = await loaded(d, w);
	await button(w, "New space").click();
	await w.getByLabel("Name of the space").fill("Coast");
	await w.getByRole("checkbox", { name: "Sea", exact: true }).check();
	await button(w, "Done").click();
	await revoked(original);
	await node(w, 2);
	await loaded(d, w);
	await notes(w);
	await expect(d.body()).toHaveText("Blue");
	await button(w, "All of this computer").click();
	await loaded(d, w);
	await checkNotes();
	await d.close();
});

test("only current direct children can open in the originating visit, and Back restores the default", async (t) => {
	const d = fixture(t);
	const a = await d.launch();
	await node(a, 2);
	await a.keyboard.press("Control+Shift+n");
	const b = await otherWindow(d);
	await node(b, 1);
	const sea = await loaded(d, a);
	const lake = await loaded(d, b);
	await checkOverlays(b, await d.native(b));
	const children = (page) =>
		page.evaluate(async () => await (await fetch("/rig/children")).json());
	const open = (id) =>
		lake.evaluate(
			async (id) =>
				(
					await fetch("/rig/open", {
						method: "POST",
						body: JSON.stringify({ id }),
					})
				).status,
			id,
		);
	assert.deepEqual(await children(lake), [{ id: 3, title: "Beach" }]);
	assert.deepEqual(await children(sea), []);
	assert.equal(await open(4), 409);
	assert.equal(
		await lake.evaluate(
			async (url) =>
				fetch(url, { mode: "no-cors" }).then(
					() => true,
					() => false,
				),
			sea.url(),
		),
		false,
	);
	const move = (parent) => {
		const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
		execFileSync(
			resolve("target/debug/rig"),
			[
				"page",
				"move",
				"3",
				"--tree-version",
				String(tree.treeVersion),
				"--parent",
				String(parent),
				"--profile",
				d.profile,
			],
			{ env: { HOME: d.home } },
		);
	};
	move(2);
	assert.equal(await open(3), 409);
	assert.deepEqual(await children(lake), []);
	assert.deepEqual(await children(sea), [{ id: 3, title: "Beach" }]);
	move(1);
	await expect(b.locator("#page-3")).toBeVisible();
	await lake.evaluate(() => {
		void fetch("/rig/open", {
			method: "POST",
			body: JSON.stringify({ id: 3 }),
		});
	});
	await expect(b.getByLabel("Node title")).toHaveValue("Beach");
	await expect(d.title()).toHaveValue("Sea");
	await revoked(lake);
	await b.keyboard.press("Alt+ArrowLeft");
	await loaded(d, b);
	await expect(b.getByLabel("Node title")).toHaveValue("Lake");
	await d.close();
});

test("a release switch replaces only the selected attachment in every window", async (t) => {
	const d = fixture(t);
	// A fabricated linked conversation can stay open without a provider.
	const id = crypto.randomUUID();
	d.db
		.prepare(
			"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/2','codex','fixture',?,'Local')",
		)
		.run(id, crypto.randomUUID());
	d.db.prepare("INSERT INTO links(rig,node) VALUES(?,2)").run(id);
	d.db
		.prepare("INSERT INTO conversation_names VALUES(?,'Review tides')")
		.run(id);
	const a = await d.launch();
	await node(a, 1);
	await a.keyboard.press("Control+Shift+n");
	const b = await otherWindow(d);
	await node(b, 2);
	await loaded(d, b);
	await notes(b);
	const body = b.getByLabel("Markdown");
	await body.press("Control+End");
	await b.keyboard.insertText(" water");
	await b.locator(".make-conversation").click();
	const draft = b.locator(".ready-chat textarea");
	await draft.fill("Unsent message");
	await expect(b.locator("footer output")).toHaveText("Saved");
	await selectDocument(b, "Sample");
	const other = await loaded(d, b);

	const chat = b.locator(".here .chat");
	await expect(chat).toBeVisible();
	const originalChat = await chat.elementHandle();
	const title = b.getByLabel("Node title");
	await title.evaluate((input) => {
		input.focus();
		input.setSelectionRange(0, 2, "backward");
	});
	let first = await loaded(d, a);
	for (const release of ["1.1.0", "1.0.0"]) {
		await version(a).selectOption(release);
		await revoked(first);
		first = await loaded(d, a, release);
		await expect(first.locator("body")).toContainText(release);
		await expect(version(b)).toHaveValue("1.0.0");
		assert.equal(await guest(d, b), other);
		assert.ok(await originalChat.evaluate((e) => e.isConnected));
		await expect(chat).toBeVisible();
		await expect(draft).toHaveValue("Unsent message");
		assert.deepEqual(
			await title.evaluate((e) => [
				e.selectionStart,
				e.selectionEnd,
				e.selectionDirection,
			]),
			[0, 2, "backward"],
		);
	}
	await notes(b);
	await body.press("Control+z");
	await expect(body).toHaveText("Blue");
	await node(b, 1);
	let second = await loaded(d, b);
	for (const release of ["1.1.0", "1.0.0"]) {
		await version(b).selectOption(release);
		await Promise.all([revoked(first), revoked(second)]);
		first = await loaded(d, a, release);
		second = await loaded(d, b, release);
		for (const page of [first, second])
			await expect(page.locator("body")).toContainText(release);
	}
	await d.close();
});

test("two counter views share updates, release the idle server and reopen after a desktop crash", async (t) => {
	const d = appDesktop(
		t,
		[[1, "a", "Harbor", "", null]],
		[
			{
				node: 1,
				name: "Counter",
				id: "harbor",
				bundles: [resolve("examples/apps/counter")],
				default: "app",
				idleMs: 120,
			},
		],
	);
	const a = await d.launch();
	await node(a, 1);
	await a.keyboard.press("Control+Shift+n");
	const b = await otherWindow(d);
	await node(b, 1);
	const first = await loaded(d, a);
	const second = await loaded(d, b);
	const count = (w, value) =>
		expect(w.getByLabel("Count", { exact: true })).toHaveText(value);
	await Promise.all([count(first, "0"), count(second, "0")]);
	await button(first, "Increment").click();
	await count(second, "1");
	await expect(button(first, "Increment")).toBeEnabled();
	await notes(a);
	await button(second, "Increment").click();
	await count(second, "2");
	await expect(button(second, "Increment")).toBeEnabled();
	await d.windowShot(second, "counter");
	await notes(b);
	const sockets = () =>
		readdirSync(join(d.root, "instances", "harbor")).filter((n) =>
			n.endsWith(".sock"),
		);
	await expect.poll(sockets).toHaveLength(0);
	await selectDocument(a, "Counter");
	await count(await loaded(d, a), "2");
	await d.crash();
	const reopened = await d.launch();
	await node(reopened, 1);
	await count(await loaded(d, reopened), "2");
	await d.close();
	assert.deepEqual(sockets(), []);
});

test("a counter switch waits for the other view's durable intent and retains post-upgrade edits on rollback", async (t) => {
	const source = resolve("examples/apps/counter");
	const upgrade = mkdtempSync("/tmp/rig-counter-");
	t.after(() => rmSync(upgrade, { recursive: true, force: true }));
	cpSync(source, upgrade, { recursive: true });
	const manifest = join(upgrade, "rig.json");
	writeFileSync(
		manifest,
		JSON.stringify({
			...JSON.parse(readFileSync(manifest, "utf8")),
			version: "1.1.0",
		}),
	);
	const d = appDesktop(
		t,
		[[1, "a", "Harbor", "", null]],
		[
			{
				node: 1,
				name: "Counter",
				id: "harbor",
				bundles: [source, upgrade],
				default: "app",
			},
		],
	);
	const a = await d.launch();
	await node(a, 1);
	await a.keyboard.press("Control+Shift+n");
	const b = await otherWindow(d);
	await node(b, 1);
	const initial = await loaded(d, b);
	await expect(button(initial, "Increment")).toBeEnabled();
	// Commit without acknowledging the reply, then leave the view.
	assert.equal(
		await initial.evaluate(
			async () =>
				(
					await fetch("/api/command", {
						method: "POST",
						headers: {
							"Content-Type": "application/json",
							"Idempotency-Key": crypto.randomUUID(),
							"If-Match": '"0"',
						},
						body: JSON.stringify({ delta: 1 }),
					})
				).status,
		),
		200,
	);
	await notes(b);
	await revoked(initial);
	await version(a).selectOption("1.1.0");
	await expect(a.getByRole("alert")).toContainText("Resolve pending");
	await loaded(d, a);
	await selectDocument(b, "Counter");
	const pending = await loaded(d, b);
	await button(pending, "Retry").click();
	await expect(button(pending, "Increment")).toBeEnabled();
	await expect(pending.locator("output")).toHaveText("1");
	await version(a).selectOption("1.1.0");
	const changed = await loaded(d, b, "1.1.0");
	await button(changed, "Increment").click();
	await expect(changed.locator("output")).toHaveText("2");
	await expect(button(changed, "Increment")).toBeEnabled();
	await version(b).selectOption("1.0.0");
	for (const w of [a, b])
		await expect((await loaded(d, w)).locator("output")).toHaveText("2");
	await d.close();
});

test("a delayed open cannot navigate after its guest has been replaced", async (t) => {
	const d = fixture(t);
	const w = await d.launch();
	await node(w, 1);
	const app = await loaded(d, w);
	const win = await d.native(w);
	await win.evaluate((w) => {
		const wc = w.webContents;
		const send = wc.send.bind(wc);
		wc.send = (channel, ...args) => {
			if (channel !== "app:update" || !args[1].open)
				return send(channel, ...args);
			wc.send = send;
			w.release = () => send(channel, ...args);
		};
	});
	await app.evaluate(() => {
		void fetch("/rig/open", {
			method: "POST",
			body: JSON.stringify({ id: 3 }),
		});
	});
	await expect
		.poll(() => win.evaluate((w) => typeof w.release))
		.toBe("function");
	await version(w).selectOption("1.1.0");
	await loaded(d, w, "1.1.0");
	await win.evaluate((w) => w.release());
	await w.evaluate(() => new Promise(requestAnimationFrame));
	await expect(d.title()).toHaveValue("Lake");
	await d.close();
});
