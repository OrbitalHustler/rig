import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { openRenderer } from "../renderer-fixture.mjs";
import { selectDocument } from "./fixture.mjs";

const original = {
	id: "board",
	name: "Board",
	version: "1",
	format: 1,
	approved: false,
	command: ["/tmp/board runtime/python", "serve.py"],
};
const next = { ...original, version: "2", approved: true };
const request = {
	action: "request",
	kind: "attach",
	node: 1,
	app: original.id,
	version: original.version,
	default: "app",
	revision: 4,
};
const attached = { ...request, id: "work", attached: true, revision: 5 };

function fixture({ dashboard, original }) {
	const pages = ["Work", "Kitchen"].map((title, index) => ({
		id: index + 1,
		title,
		body: "A note",
		parent: null,
		revision: 1,
	}));
	window.saved = Promise.withResolvers();
	window.pages = {
		onClose() {},
		onConnection() {},
		onChange() {},
		onDashboard: () => () => {},
		journalLinks: async () => ({ incoming: [], outgoing: [] }),
		dashboard: async () => dashboard,
		list: async () => ({
			sequence: 0,
			tree: { pages, treeVersion: 1, undo: null },
			rows: [],
			drafts: [],
			layout: null,
		}),
		checkpoint: async () => true,
		async save(page) {
			window.saving = page;
			return window.saved.promise;
		},
	};
	const state = {
		generation: "4316044d-edb5-4bea-94cb-fed4c69feeb0",
		releases: [original],
		pending: [],
		instances: [],
		revisions: { 1: 4 },
	};
	window.calls = [];
	window.visits = [];
	window.localApps = {
		catalog: () => structuredClone(state),
		onCatalog(signal) {
			window.publish = (patch) => {
				Object.assign(state, patch);
				signal();
			};
			return () => {
				delete window.publish;
			};
		},
		async manage(operation) {
			window.calls.push(operation);
			return window.answer ?? {};
		},
		mount(node, visit, receive, selection) {
			window.visits.push([node, visit, selection]);
			window.receive = receive;
			receive({ version: "1" });
			return () => window.visits.push("unmount");
		},
		bounds(_visit, rect) {
			window.visible = !!rect;
		},
	};
}

async function start(t) {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1280, height: 820 },
		fixture,
		{ original },
	);
	t.after(() => assert.deepEqual(errors, []));
	await page.locator("#page-1").click();
	assert.deepEqual(errors, []);
	const button = (name) => page.getByRole("button", { name, exact: true });
	return {
		page,
		button,
		click: (name) => button(name).click(),
		publish: (patch) => page.evaluate((p) => window.publish(p), patch),
		calls: () => page.evaluate(() => window.calls),
		dialog: page.getByRole("dialog", { name: "Node apps" }),
		shot: async (name) => {
			if (process.env.RIG_APP_SHOTS)
				await page.screenshot({
					path: `${process.env.RIG_APP_SHOTS}/${name}.png`,
				});
		},
	};
}

test("approval, attach and detach keep Notes mounted through an interrupted save", async (t) => {
	const { page, click, button, publish, calls, dialog, shot } = await start(t);
	const notes = page.getByLabel("Markdown", { exact: true });
	await notes.press("Control+End");
	await page.keyboard.insertText(" in progress");
	await page.keyboard.press("Shift+Home");
	await page.waitForFunction(() => window.saving);
	await notes.evaluate((el) => {
		window.originalEditor = el;
	});
	await click("Apps");
	await expect(dialog).toContainText("full access");
	await expect(dialog).toContainText(JSON.stringify(original.command));
	await expect(button("Attach")).toHaveCount(0);
	await shot("approval");
	await dialog.getByText("Installed bundle in this profile").click();
	await expect(dialog.getByText(/versions\/board\/1/)).toBeVisible();
	await click("Approve release");
	assert.deepEqual(await calls(), [
		{ action: "approve", app: "board", version: "1" },
	]);
	await publish({ releases: [{ ...original, approved: true }, next] });
	await click("Attach");
	assert.deepEqual((await calls()).at(-1), request);
	await publish({ instances: [attached], revisions: { 1: 5 } });
	await expect(dialog).toContainText("Detaching keeps");
	await click("Close");
	await expect(notes).toHaveText("A note in progress");
	await expect(page.locator(".document-tree > button").first()).toHaveAttribute(
		"aria-current",
		"true",
	);
	await shot("attached");
	await selectDocument(page, "Board");
	await expect.poll(() => page.evaluate(() => window.visible)).toBe(true);
	await click("Apps");
	await expect.poll(() => page.evaluate(() => window.visible)).toBe(false);
	await click("Open Note by default");
	assert.deepEqual((await calls()).at(-1), {
		...request,
		kind: "default",
		default: "notes",
		revision: 5,
	});
	await publish({
		instances: [{ ...attached, default: "notes", revision: 6 }],
		revisions: { 1: 6 },
	});
	await expect(button("Open app by default")).toBeVisible();
	await page.setViewportSize({ width: 680, height: 540 });
	await dialog.getByLabel("App version").selectOption("board@2");
	await shot("switch");
	await page.evaluate(() => {
		window.answer = { error: "Revision changed" };
	});
	await click("Switch version");
	await expect(dialog.getByRole("alert")).toHaveText("Revision changed");
	await expect(dialog.getByRole("alert")).toBeInViewport({ ratio: 1 });
	await shot("error");
	const change = {
		...request,
		kind: "switch",
		default: "notes",
		version: "2",
		revision: 6,
	};
	assert.deepEqual((await calls()).at(-1), change);
	await page.evaluate(() => {
		delete window.answer;
	});
	await publish({
		instances: [{ ...attached, default: "notes", version: "2", revision: 7 }],
		revisions: { 1: 7 },
	});
	await expect(dialog.getByLabel("App version")).toHaveValue("board@2");
	await dialog.getByLabel("App version").selectOption("board@1");
	await click("Switch version");
	assert.deepEqual((await calls()).at(-1), {
		...change,
		version: "1",
		revision: 7,
	});
	await publish({
		instances: [{ ...attached, default: "notes", revision: 8 }],
		revisions: { 1: 8 },
	});
	await page.keyboard.press("Escape");
	await expect.poll(() => page.evaluate(() => window.visible)).toBe(true);
	// A single visit survives two executable changes. Only a changed
	// release should replace its mount, never a change of opening preference.
	const visits = await page.evaluate(() => window.visits);
	const token = visits[0][1];
	assert.deepEqual(visits, [
		[1, token, "work@1"],
		"unmount",
		[1, token, "work@2"],
		"unmount",
		[1, token, "work@1"],
	]);
	await selectDocument(page, "Note");
	await expect(notes).toBeFocused();
	assert.equal(
		await page.evaluate(() => getSelection().toString()),
		"A note in progress",
	);
	await shot("narrow");
	await click("Apps");
	await click("Detach");
	assert.deepEqual((await calls()).at(-1), {
		...change,
		kind: "detach",
		version: "1",
		revision: 8,
	});
	await publish({
		instances: [{ ...attached, attached: false, revision: 9 }],
		revisions: { 1: 9 },
	});
	await expect(dialog).toContainText("saved data");
	await click("Close");
	await expect(page.locator(".application-entry")).toHaveCount(0);
	assert.equal(
		await notes.evaluate((el) => el === window.originalEditor),
		true,
	);
	await expect(notes).toHaveText("A note in progress");
	await expect(page.locator("footer")).not.toHaveText("Saved");
	await page.evaluate(() =>
		window.saved.resolve({ status: "saved", revision: 2 }),
	);
	await expect(page.locator("footer")).toContainText("Saved");
});

test("CLI requests need exact approval and new defaults take effect on return", async (t) => {
	const { page, click, button, publish, calls, dialog, shot } = await start(t);
	const pending = [{ ...request, requestId: "first" }];
	await publish({ pending });
	await expect(button("Apps")).toHaveAttribute("title", "App request pending");
	await click("Apps");
	await expect(dialog).toContainText("Pending attach");
	await click("Reject request");
	assert.deepEqual(await calls(), [{ action: "reject", requestId: "first" }]);
	const release = { ...original, name: "Static", id: "gallery", command: null };
	await publish({
		releases: [original, release],
		pending: [{ ...request, app: "gallery", requestId: "second" }],
	});
	await expect(dialog).toContainText("Static app");
	await shot("pending");
	await click("Approve release");
	assert.deepEqual((await calls()).at(-1), {
		action: "approve",
		app: "gallery",
		version: "1",
	});
	await publish({
		pending: [],
		releases: [original, { ...release, approved: true }],
		instances: [{ ...attached, app: "gallery" }],
		revisions: { 1: 5 },
	});
	await click("Close");
	await expect(page.locator(".application-entry")).toHaveAttribute(
		"aria-current",
		"false",
	);
	await page.locator("#page-2").click();
	await expect(page.locator(".application-entry")).toHaveCount(0);
	await page.locator("#page-1").click();
	await expect(page.locator(".application-entry")).toHaveAttribute(
		"aria-current",
		"true",
	);
	await page.evaluate(() => window.receive({ error: "Runtime unavailable" }));
	await expect(page.getByRole("alert")).toContainText("Runtime unavailable");
	await selectDocument(page, "Note");
	await expect(page.getByLabel("Markdown", { exact: true })).toHaveText(
		"A note",
	);
});

test("a CLI install during a click cannot retarget a release approval", async (t) => {
	const { page, click, button, publish, calls, dialog } = await start(t);
	await click("Apps");
	await button("Approve release").hover();
	await page.mouse.down();
	await publish({
		releases: [{ ...original, id: "alpha", name: "Alpha" }, original],
	});
	await expect(dialog.getByRole("option")).toHaveCount(2);
	await page.mouse.up();
	assert.deepEqual(await calls(), [
		{ action: "approve", app: "board", version: "1" },
	]);
});

test("a new node revision cancels a pending detach gesture", async (t) => {
	const { page, click, button, publish, calls, dialog } = await start(t);
	const installed = { ...original, approved: true };
	await publish({
		releases: [installed, next],
		instances: [attached],
		revisions: { 1: 5 },
	});
	await click("Apps");
	await button("Detach").hover();
	await page.mouse.down();
	await publish({
		instances: [{ ...attached, version: "2", revision: 6 }],
		revisions: { 1: 6 },
	});
	await expect(dialog.getByLabel("App version")).toHaveValue("board@2");
	await page.mouse.up();
	assert.deepEqual(await calls(), []);
	await publish({
		releases: [installed, next, { ...original, version: "3", format: 2 }],
	});
	await dialog.getByLabel("App version").selectOption("board@3");
	await expect(dialog).toContainText("different data format");
	await expect(button("Approve release")).toHaveCount(0);
	await expect(button("Switch version")).toHaveCount(0);
});

test("another window approving a release cannot turn Space into an attach", async (t) => {
	const { page, click, button, publish, calls } = await start(t);
	await click("Apps");
	await button("Approve release").focus();
	await page.keyboard.down("Space");
	await publish({ releases: [{ ...original, approved: true }] });
	await expect(button("Attach")).toBeVisible();
	await page.keyboard.up("Space");
	assert.deepEqual(await calls(), []);
});
