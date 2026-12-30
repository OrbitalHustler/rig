import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import {
	confirmDelete,
	desktop,
	reopenTab,
	savedTabs,
	seedTree,
	sharedEditor,
} from "./fixture-pages.mjs";

test("a rejected save stays paused after a window crash, including later typing", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [[1, "a", "Saved", "", null]]);
	db.exec(
		"CREATE TRIGGER failed BEFORE UPDATE OF title ON pages BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	let win = await d.launch();
	await d.rows().first().click();
	assert.equal(
		await win.evaluate(() =>
			window.pages.save({ id: 1, revision: 1, title: "Two\nlines", body: "" }),
		),
		"rejected",
	);
	await d.title().fill("Rejected");
	await expect(win.getByRole("alert")).toContainText("Last save rejected");
	await d.title().fill("Later");
	const file = join(d.profile, ".draft-1.json");
	await expect
		.poll(() => JSON.parse(readFileSync(file)).latest.title)
		.toBe("Later");
	await d.crash();
	db.exec("DROP TRIGGER failed");
	win = await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("Later");
	await expect(win.getByRole("alert")).toContainText("Last save rejected");
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Saved");
	await d.retry();
	await d.saved();
	await d.close();
	assert.equal(existsSync(file), false);
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Later");
});

test("failed drafts survive switching, closing tabs and partial retry", async (t) => {
	const {
		launch,
		profile,
		database,
		rows,
		title,
		body,
		resize,
		shot,
		close,
		retry,
		requestClose,
		saved,
	} = desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Notes", "First", null],
		[2, "b", "Notes", "Second", null],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const alert = () => win.getByRole("alert");
	const data = () =>
		db
			.prepare("SELECT title,body FROM pages ORDER BY id")
			.all()
			.map(Object.values);
	await resize(560, 360);
	await expect(rows()).toHaveCount(2);
	db.exec("BEGIN IMMEDIATE");
	await title().fill("Release notes");
	await rows().last().click();
	await expect(body()).toHaveText("Second");
	await expect(alert()).toContainText("save");
	await title().fill("Release notes");
	await body().press("Control+End");
	await win.keyboard.insertText(" B");
	await expect(alert().locator(".failed-page")).toHaveCount(2);
	await rows().first().click();
	await body().press("Control+End");
	await win.keyboard.insertText(" A");
	await shot("drafts");
	await win.keyboard.press("Control+w");
	await expect(body()).toHaveText("Second B");
	await requestClose();
	await expect(alert().getByRole("button", { name: "Retry" })).toBeEnabled();
	assert.deepEqual(data(), [
		["Notes", "First"],
		["Notes", "Second"],
	]);
	db.exec(
		`ROLLBACK; CREATE TRIGGER fail_first BEFORE UPDATE ON pages WHEN OLD.id=1 BEGIN SELECT RAISE(ABORT,'first locked'); END;`,
	);
	await retry();
	await expect.poll(data).toEqual([
		["Notes", "First"],
		["Release notes", "Second B"],
	]);
	await expect(alert().locator(".failed-page")).toHaveCount(1);
	await title().fill("Second saved");
	await expect.poll(() => data()[1]).toEqual(["Second saved", "Second B"]);
	await expect(alert().locator(".failed-page")).toHaveCount(1);
	await alert().locator(".failed-page").click();
	await expect(body()).toHaveText("First A");
	await title().fill("Release notes A");
	db.exec("DROP TRIGGER fail_first");
	await retry();
	await saved();
	await close();
	win = await reopenTab(await launch(), 1);
	await expect(body()).toHaveText("First A");
	await expect(title()).toHaveValue("Release notes A");
	await rows().last().click();
	await expect(body()).toHaveText("Second B");
	await close();
	assert.deepEqual(data(), [
		["Release notes A", "First A"],
		["Second saved", "Second B"],
	]);
});

test("first frame load repeats before save and leaves the rollback layout alone", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "aa", "First", "A", null],
		[2, "bb", "Second", "B", null],
	]);
	const prior = JSON.stringify({ tabs: [2, 1], selected: 1, collapsed: [2] });
	db.prepare("INSERT INTO workspace VALUES(1,?)").run(prior);
	for (let i = 0; i < 3; i++) {
		const win = await d.launch();
		await expect(win.getByRole("tab")).toHaveText(
			i === 2 ? ["First"] : ["Second", "First"],
		);
		if (i === 0) {
			await d.crash();
			assert.equal(db.prepare("SELECT count(*) AS n FROM frame").get().n, 0);
		} else {
			if (i === 1)
				await win.getByRole("button", { name: "Close Second" }).click();
			await d.close();
		}
		assert.equal(
			db.prepare("SELECT layout FROM workspace").get().layout,
			prior,
		);
	}
});

test("create and layout commits survive lost confirmations and retry", async (t) => {
	const normal = desktop(t);
	const main = join(normal.home, "drop-replies.cjs");
	// Run the real handlers, losing only the first successful reply of each kind.
	writeFileSync(
		main,
		`
const { ipcMain } = require("electron");
const handle = ipcMain.handle.bind(ipcMain);
const drop = new Set(["create", "remember"]);
ipcMain.handle = (channel, handler) => {
 if (!drop.has(channel)) return handle(channel, handler);
 return handle(channel, async (...args) => {
  const result = await handler(...args);
  if (drop.delete(channel)) throw new Error("Lost reply");
  return result;
 });
};
require(${JSON.stringify(resolve("desktop/main.cjs"))});
`,
	);
	const d = desktop(t, main);
	const db = seedTree(t, d.profile, d.database, [
		[1, "root", "Atlas", "", null],
	]);
	const win = await d.launch();
	await d.rows().first().click();
	const alert = win.getByRole("alert");
	await d.resize(560, 360);
	await d.rows().first().hover();
	await win.getByRole("button", { name: "More actions for Atlas" }).click();
	await win.getByRole("button", { name: "Add child", exact: true }).click();
	await expect(alert).toContainText("Couldn’t confirm node creation");
	await expect(d.rows()).toHaveText(["Atlas", "Untitled"]);
	const pages = () =>
		db.prepare("SELECT id,token,parent_id FROM pages ORDER BY id").all();
	const committed = pages();
	assert.equal(committed.length, 2);
	assert.equal(committed[1].parent_id, 1);
	await alert.getByRole("button", { name: "Dismiss" }).click();
	await d.rows().last().click();
	await expect(d.rows()).toHaveText(["Atlas", "Untitled"]);
	assert.deepEqual(pages(), committed);
	await d.saved();

	await d.requestClose();
	await expect(alert).toContainText("Couldn’t confirm layout save");
	const layout = () => savedTabs(db);
	assert.deepEqual(layout(), { tabs: [1, 2], selected: 2, collapsed: [] });
	await d.rows().first().click();
	await d.retry();
	await d.saved();
	assert.deepEqual(layout(), { tabs: [1, 2], selected: 1, collapsed: [] });
	await d.close();

	const reopened = await reopenTab(await normal.launch(d.profile));
	await expect(reopened.getByRole("tab")).toHaveText(["Atlas", "Untitled"]);
	await expect(normal.title()).toHaveValue("Atlas");
	assert.deepEqual(pages(), committed);
	await normal.close();
});

test("close veto and failed startup preserve prior layout", async (t) => {
	const { launch, profile, database, rows, body, close, requestClose, retry } =
		desktop(t);
	const db = seedTree(t, profile, database, [
		[8, "a", "Atlas", "Original", null, 1],
		[1, "b", "Plan", "Later", null, 2],
		[4, "c", "Child", "Draft", 8, 1],
		[3, "d", "Lost", "Undo", 8, 2, 1],
	]);
	const data = () => db.prepare("SELECT * FROM pages ORDER BY id").all();
	const before = data();
	let win = await launch();
	await win.locator("button.page").first().click();
	await expect(body()).toHaveText("Original");
	await rows().nth(1).click();
	db.exec("BEGIN IMMEDIATE");
	await requestClose();
	await expect(win.getByRole("alert")).toContainText(
		"Couldn’t confirm layout save",
	);
	await rows().last().click();
	db.exec("ROLLBACK");
	await retry();
	await expect(win.getByRole("alert")).toHaveCount(0);
	assert.deepEqual(savedTabs(db), {
		tabs: [8, 4, 1],
		selected: 1,
		collapsed: [],
	});
	await close();
	assert.deepEqual(data(), before);
	chmodSync(database, 0);
	win = await launch();
	await expect(win.getByRole("alert")).toContainText("open");
	chmodSync(database, 0o600);
	await close(false, true);
	win = await reopenTab(await launch(), 2);
	await expect(win.getByRole("tab")).toHaveText(["Atlas", "Child", "Plan"]);
	await expect(body()).toHaveText("Later");
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(body()).toHaveText("Undo");
	for (let i = 3; i >= 0; i--) {
		await win.keyboard.press("Control+w");
		await expect(win.getByRole("tab")).toHaveCount(i);
	}
	await close();
	win = await launch();
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	await expect(win.getByRole("tab")).toHaveCount(0);
	await rows().first().click({ button: "middle" });
	await expect(win.locator(".see-dashboard")).toBeVisible();
	await win.getByRole("tab").click();
	await expect(body()).toHaveText("Original");
	await close();
});

test("Back skips deleted entries and the page already shown as fallback", async (t) => {
	const { launch, profile, database, rows, body, close } = sharedEditor(t);
	seedTree(t, profile, database, [
		[1, "a", "Atlas", "A", null],
		[2, "b", "Build", "B", null],
		[3, "c", "Check", "C", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await rows().nth(1).click();
	await rows().nth(2).click();
	await win.keyboard.press("Delete");
	await confirmDelete(win);
	await expect(body()).toHaveText("B");
	await win.getByRole("button", { name: "Back" }).click();
	await expect(body()).toHaveText("A");
	await win.getByRole("button", { name: "Forward" }).click();
	await expect(body()).toHaveText("B");
	await expect(win.getByRole("button", { name: "Forward" })).toBeDisabled();
	await close();
});

test("history shortcuts override caret movement only for plain Alt arrows", async (t) => {
	const { launch, profile, database, rows, body, close } = sharedEditor(t);
	seedTree(t, profile, database, [
		[1, "a", "One", "First body", null],
		[2, "b", "Two", "Second body", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await rows().last().click();
	await body().press("Control+End");
	await win.keyboard.press("Alt+Shift+ArrowLeft");
	assert.ok(
		await win.evaluate(() => window.getSelection().toString().length > 0),
	);
	await expect(body()).toHaveText("Second body");
	await body().press("Control+End");
	await win.keyboard.press("Alt+ArrowLeft");
	await expect(body()).toHaveText("First body");
	await body().press("Control+Home");
	await win.keyboard.press("Alt+ArrowRight");
	await expect(body()).toHaveText("Second body");
	await rows().last().press("Alt+ArrowRight");
	await expect(win.getByRole("button", { name: "Collapse One" })).toBeVisible();
	await rows().last().press("Alt+ArrowLeft");
	await expect(win.getByRole("button", { name: "Collapse One" })).toHaveCount(
		0,
	);
	await expect(body()).toHaveText("Second body");
	await close();
});

test("filtering scrolled results reveals the target and distinguishes long duplicate paths", async (t) => {
	const { launch, profile, database, title, resize, close, shot } =
		sharedEditor(t);
	seedTree(t, profile, database, [
		[1, "a", "Documentation for the product beta", "", null],
		[2, "b", "Daily implementation and verification milestones", "", 1],
		...Array.from({ length: 48 }, (_, i) => [
			i + 3,
			String(i),
			i % 2 ? "Todo" : "Note",
			"",
			2,
		]),
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await resize(560, 360);
	await win
		.getByRole("button", { name: "Go to anything", exact: true })
		.click();
	const matches = win.locator(".matches");
	const current = matches.locator(".highlight");
	await win.keyboard.type("No");
	await matches.hover();
	await win.mouse.wheel(0, 700);
	await expect(current).not.toBeInViewport();
	await win.keyboard.type("te");
	await expect(current).toBeInViewport({ ratio: 1 });
	const ids = matches.locator("small");
	await expect(ids.first()).toHaveText("#3");
	await expect(ids.nth(1)).toHaveText("#5");
	await expect(ids.first()).toBeInViewport({ ratio: 1 });
	await expect(ids.nth(1)).toBeInViewport({ ratio: 1 });
	await shot("duplicates");
	await win.keyboard.press("Enter");
	await expect(title()).toHaveValue("Note");
	await expect(win.locator("#page-3")).toHaveAttribute("aria-current", "page");
	await close();
});

test("reopening the sole tab keeps each intervening dashboard visit", async (t) => {
	const { launch, profile, database, rows, body, close } = sharedEditor(t);
	seedTree(t, profile, database, [
		[1, "a", "One", "A", null],
		[2, "b", "Two", "B", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	const back = win.getByRole("button", { name: "Back" }),
		forward = win.getByRole("button", { name: "Forward" });
	await expect(body()).toHaveText("A");
	const dashboard = win.locator(".see-dashboard");
	await win.keyboard.press("Control+w");
	await expect(dashboard).toBeVisible();
	await rows().first().click();
	await expect(body()).toHaveText("A");
	// The dashboard selected on close is a real visit between the two opens.
	async function visit(direction, text) {
		await direction.click();
		if (text) await expect(body()).toHaveText(text);
		else await expect(dashboard).toBeVisible();
	}
	await visit(back);
	await visit(back, "A");
	await visit(back);
	await expect(back).toBeDisabled();
	await visit(forward, "A");
	await visit(forward);
	await visit(forward, "A");
	await expect(forward).toBeDisabled();
	await win.keyboard.press("Control+w");
	await visit(back, "A");
	await win.keyboard.press("Control+w");
	await rows().last().click();
	await visit(back);
	await visit(back, "A");
	await visit(forward);
	await visit(forward, "B");
	await visit(back);
	await visit(back, "A");
	await rows().last().press("Delete");
	await confirmDelete(win);
	await expect(rows()).toHaveCount(1);
	await expect(body()).toHaveText("A");
	await visit(forward);
	await expect(forward).toBeDisabled();
	await close();
});

test("Markdown undo and redo follow the page, including closed tabs and restored branches", async (t) => {
	const { launch, profile, database, rows, body, close, saved } = desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Project", "Parent", null],
		[2, "b", "Notes", "A", 1],
		[3, "c", "Notes", "B", null],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const tab = (i) => win.getByRole("tab").nth(i);
	const check = async (text) => expect(body()).toHaveText(text);
	async function append(text) {
		await body().press("Control+End");
		await win.keyboard.insertText(text);
	}
	await rows().nth(1).click();
	await append(" one");
	await rows().last().click();
	await append(" two");
	await tab(1).click();
	await check("A one");
	await body().press("Control+z");
	await check("A");
	await win.keyboard.press("Control+w");
	await check("B two");
	await body().press("Control+z");
	await check("B");
	await rows().nth(1).click();
	await check("A");
	await body().press("Control+Shift+Z");
	await check("A one");
	await win.keyboard.press("Alt+ArrowLeft");
	await check("B");
	await body().press("Control+Shift+Z");
	await check("B two");
	await win.keyboard.press("Alt+ArrowRight");
	await check("A one");
	await rows().first().press("Delete");
	await confirmDelete(win);
	await check("B two");
	await body().press("Control+z");
	await check("B");
	await body().press("Control+z");
	await check("B");
	await expect(rows()).toHaveText(["Notes"]);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await rows().nth(1).click();
	await check("A one");
	await body().press("Control+z");
	await check("A");
	await append(" changed");
	await check("A changed");
	await body().press("Control+Shift+Z");
	await check("A changed");
	await rows().last().click();
	await body().press("Control+Shift+Z");
	await check("B two");
	await saved();
	await close();
	assert.deepEqual(
		db
			.prepare("SELECT body FROM pages ORDER BY id")
			.all()
			.map((p) => p.body),
		["Parent", "A changed", "B two"],
	);
	win = await reopenTab(await launch(), 1);
	await check("B two");
	await body().press("Control+z");
	await check("B two");
	await rows().nth(1).click();
	await body().press("Control+z");
	await check("A changed");
	await close();
});

test("Markdown scroll, selection and cursor return with their page", async (t) => {
	const { launch, profile, database, rows, body, shot, close } =
		sharedEditor(t);
	const lines = Array.from(
		{ length: 120 },
		(_, i) => `Paragraph ${i + 1}`,
	).join("\n");
	seedTree(t, profile, database, [
		[1, "a", "Notes", lines, null],
		[2, "b", "Notes", "abcdefgh", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();

	const offset = () =>
		win.locator(".cm-scroller").evaluate((node) => node.scrollTop);
	await body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	await expect.poll(offset).toBeGreaterThan(1000);
	const bottom = await offset();
	await rows().last().click();
	await body().press("Control+Home");
	await win.keyboard.press("ArrowRight");
	await win.keyboard.press("ArrowRight");
	await win.keyboard.press("Alt+ArrowLeft");
	await expect.poll(offset).toBe(bottom);
	await body().focus();
	await expect
		.poll(() => win.evaluate(() => window.getSelection().toString()))
		.toBe("Paragraph 120");
	await shot("restored-selection");
	await win.keyboard.insertText("Last line");
	await expect(body().locator(".cm-line").last()).toHaveText("Last line");
	// CodeMirror scrolls the edited caret into view on its next measure.
	await win.evaluate(() => new Promise(requestAnimationFrame));
	const postEdit = await offset();
	await win.keyboard.press("Alt+ArrowRight");
	await expect(body()).toHaveText("abcdefgh");
	await body().focus();
	await win.keyboard.insertText("!");
	await expect(body()).toHaveText("ab!cdefgh");
	await rows().first().click();
	await expect.poll(offset).toBe(postEdit);
	await win.locator(".cm-scroller").hover();
	await win.mouse.wheel(0, -800);
	await expect.poll(offset).toBeLessThan(bottom - 500);
	const middle = await offset();
	await win.keyboard.press("Control+w");
	await expect(body()).toHaveText("ab!cdefgh");
	// Revisit and leave again in the same frame, before an asynchronous
	// CodeMirror measure could finish restoring the original scroll offset.
	await win.evaluate(() => {
		document.getElementById("page-1").click();
		document.getElementById("page-2").click();
	});
	await rows().first().click();
	await expect.poll(offset).toBe(middle);
	await close();
});

test("Markdown history respects visit boundaries, failed saves and a cold start", async (t) => {
	const { launch, profile, database, rows, body, title, close, retry, saved } =
		desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "One", "start", null],
		[2, "b", "Two", "start", null],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	await body().press("Control+End");
	await win.keyboard.type("1");
	await rows().last().click();
	await rows().first().click();
	await body().focus();
	await win.keyboard.type("2");
	await expect(body()).toHaveText("start12");
	await saved();
	db.exec("BEGIN IMMEDIATE");
	await body().press("Control+z");
	await expect(body()).toHaveText("start1");
	await expect(win.getByRole("alert")).toContainText("save");
	await rows().last().click();
	await expect(body()).toHaveText("start");
	await rows().first().click();
	await body().press("Control+z");
	await expect(body()).toHaveText("start");
	await body().press("Control+y");
	await expect(body()).toHaveText("start1");
	db.exec("ROLLBACK");
	await retry();
	await saved();
	await title().fill("Two");
	await rows().last().click();
	await body().press("Control+y");
	await expect(body()).toHaveText("start");
	await rows().first().click();
	await body().press("Control+y");
	await expect(body()).toHaveText("start12");
	await body().press("Control+z");
	await expect(body()).toHaveText("start1");
	await close();
	win = await reopenTab(await launch());
	await expect(rows()).toHaveText(["Two", "Two"]);
	await expect(body()).toHaveText("start1");
	await body().press("Control+y");
	await expect(body()).toHaveText("start1");
	await body().press("Control+z");
	await expect(body()).toHaveText("start1");
	await close();
});
