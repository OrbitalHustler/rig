import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import {
	confirmDelete,
	desktop,
	fixtureDatabase,
	fixtureRequest,
	reopenTab,
	seedTree,
	sharedEditor,
} from "./fixture-pages.mjs";

test("Node actions routes shortcuts to the invoking row and returns focus", async (t) => {
	const { launch, rows, profile, database, title, body, close, shot } =
		sharedEditor(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Atlas", "Notes", null],
		[2, "b", "Review", "", null],
		[3, "c", "Draft", "", null],
	]);
	const win = await launch();
	const middle = win.locator("#page-2");
	await rows().last().click();
	await rows().first().click();
	const menu = win.getByRole("dialog", { name: "Node actions" });
	async function shortcut(key) {
		await middle.click({ button: "right" });
		await expect(menu).toBeVisible();
		await win.keyboard.press(key);
		await expect(menu).toHaveCount(0);
	}
	await shortcut("Alt+ArrowDown");
	await expect(rows()).toHaveText(["Atlas", "Draft", "Review"]);
	await expect(middle).toBeFocused();
	await win.keyboard.press("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Atlas", "Review", "Draft"]);
	await shortcut("Alt+ArrowRight");
	const parent = () =>
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id;
	await expect.poll(parent).toBe(1);
	await expect(middle).toBeFocused();
	await shortcut("Alt+ArrowLeft");
	await expect.poll(parent).toBe(null);
	await expect(middle).toBeFocused();
	await shortcut("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Review", "Atlas", "Draft"]);
	await shortcut("Delete");
	await expect(
		win.getByRole("heading", { name: "Delete 1 node?" }),
	).toBeVisible();
	await expect(win.getByRole("button", { name: "Cancel" })).toBeFocused();
	await win.keyboard.press("Delete");
	await shot("delete-one");
	await win.keyboard.press("Escape");
	await expect(middle).toBeFocused();
	await expect(title()).toHaveValue("Atlas");
	await expect(rows()).toHaveText(["Review", "Atlas", "Draft"]);
	await title().press("Home");
	await win.keyboard.press("Delete");
	await expect(title()).toHaveValue("tlas");
	await body().press("Control+Home");
	await win.keyboard.press("Delete");
	await expect(body()).toHaveText("otes");
	await close();
});

test("collapsed deletion requires the exact confirmed pages even after refresh", async (t) => {
	const { home, launch, rows, profile, database, title, close, shot, resize } =
		sharedEditor(t);
	const name = `Research ${"notes ".repeat(12).trim()}`;
	const db = seedTree(t, profile, database, [
		[1, "a", "Atlas", "Notes", null],
		[2, "b", name, "", null],
		[3, "c", "Draft", "", 2],
		[4, "d", "Ideas", "", 3],
	]);
	const win = await launch();
	await win.locator("#page-1").click();
	await resize(580, 420);
	const root = win.locator("#page-2");
	await win.getByRole("button", { name: `Collapse ${name}` }).click();
	await root.click({ button: "right" });
	await win.getByRole("button", { name: /Delete subtree/ }).click();
	const heading = win.getByRole("dialog").getByRole("heading");
	await expect(heading).toHaveText("Delete 3 nodes?");
	await shot("delete-branch");
	await win.getByRole("button", { name: "Cancel" }).click();
	await expect(root).toBeFocused();
	await expect(rows()).toHaveCount(2);
	await expect(title()).toHaveValue("Atlas");
	await expect(rows().first()).toHaveAttribute("aria-current", "page");
	await win.keyboard.press("Delete");
	await expect(heading).toHaveText("Delete 3 nodes?");
	fixtureRequest(home, database, { op: "create", token: "late", parent: 4 });
	fixtureRequest(home, database, {
		op: "create",
		token: "sentinel",
		parent: null,
	});
	await expect(win.locator("#page-6")).toHaveCount(1);
	await expect(heading).toHaveText("Delete 3 nodes?");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("Nothing deleted");
	await shot("stale");
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL").get().n,
		6,
	);
	await expect(root).toBeFocused();
	await win.keyboard.press("Delete");
	await expect(heading).toHaveText("Delete 4 nodes?");
	await confirmDelete(win);
	await expect(rows()).toHaveText(["Atlas", "Untitled"]);
	await expect(title()).toHaveValue("Atlas");
	await win.keyboard.press("Control+z");
	await expect(root).toBeFocused();
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL").get().n,
		6,
	);
	await close();
});

test("retry cannot expand a confirmed deletion", async (t) => {
	const { home, profile, database, launch, rows, close } = sharedEditor(t);
	const db = seedTree(t, profile, database, [[1, "a", "Atlas", "", null]]);
	const win = await launch();
	await expect(rows()).toHaveCount(1);
	db.exec(
		"CREATE TRIGGER reject_delete BEFORE UPDATE OF deleted ON pages BEGIN SELECT RAISE(ABORT,'blocked'); END",
	);
	await rows().first().press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("deletion");
	db.exec("DROP TRIGGER reject_delete");
	fixtureRequest(home, database, { op: "create", token: "late", parent: 1 });
	await expect(rows()).toHaveCount(2);
	await expect(win.getByRole("button", { name: "Retry" })).toHaveCount(0);
	await expect(win.getByRole("alert")).toContainText("deletion");
	await win.getByRole("button", { name: "Dismiss" }).click();
	await expect(rows()).toHaveText(["Atlas", "Untitled"]);
	await close();
});

test("keyboard moves keep the focused row within the scrolling sidebar", async (t) => {
	const { launch, rows, resize, shot, close, profile, database } =
		sharedEditor(t);
	seedTree(t, profile, database, [
		[1, "a", "Atlas", "", null],
		[2, "b", "Workbench", "", null],
		...Array.from({ length: 34 }, (_, i) => [
			i + 3,
			String(i),
			`Note ${i + 1}`,
			"",
			2,
		]),
	]);
	const win = await launch();
	await resize(1150, 740);
	const atlas = win.locator("#page-1");
	await expect(rows()).toHaveCount(36);
	await atlas.click();
	async function move(direction, position) {
		// Send to the actual focus target. Locator actions could scroll it into view.
		await win.keyboard.press(`Alt+Arrow${direction}`);
		await expect(position).toHaveAttribute("id", "page-1");
		await expect(atlas).toBeFocused();
		await expect(atlas).toHaveAttribute("aria-current", "page");
		await shot(`move-${direction.toLowerCase()}`);
		const bounds = await atlas.evaluate((button) => {
			const row = button.closest(".row").getBoundingClientRect();
			const nav = button.closest("nav").getBoundingClientRect();
			return {
				top: row.top,
				bottom: row.bottom,
				start: nav.top,
				end: nav.bottom,
			};
		});
		assert.ok(
			bounds.top >= bounds.start && bounds.bottom <= bounds.end,
			JSON.stringify(bounds),
		);
	}
	await move("Down", rows().last());
	await move("Up", rows().first());
	await close();
});

test("shrinking the window keeps the Go to anything highlight and focused tree row visible", async (t) => {
	const d = sharedEditor(t);
	seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 39 }, (_, i) => [
			i + 1,
			String(i),
			`Note ${i + 1}`,
			"",
			null,
		]),
	);
	const win = await d.launch(d.profile, undefined, [1260, 840]);
	await expect(d.rows()).toHaveCount(39);
	await win.keyboard.press("Control+k");
	const results = win.locator(".matches button");
	await win.locator(".finder input").fill("Note");
	await expect(results).toHaveCount(39);
	await win.keyboard.press("ArrowUp");
	const highlight = win.locator(".matches .highlight");
	await expect(highlight.locator("small")).toHaveText("#39");
	await expect(highlight).toBeInViewport();
	await d.resize(560, 360);
	await expect(highlight).toBeInViewport({ ratio: 1 });
	await expect(highlight.locator("small")).toHaveText("#39");
	await expect(win.locator(".finder input")).toBeFocused();

	// Tab through Close and the first result. Enter acts on the focused button.
	await d.resize(1260, 840);
	await win.keyboard.press("Tab");
	await win.keyboard.press("Tab");
	await win.keyboard.press("Tab");
	const second = results.nth(1);
	await expect(second).toBeFocused();
	await d.resize(560, 360);
	await expect(second).toBeInViewport({ ratio: 1 });
	await expect(highlight).toBeFocused();
	await win.keyboard.press("Enter");
	await expect(win.locator("#page-2")).toHaveAttribute("aria-current", "page");

	await d.resize(1260, 840);
	// Keyboard focus can be on a different page than the open editor.
	const last = win.locator("#page-39");
	await last.focus();
	await expect(last).toBeInViewport();
	await d.resize(560, 360);
	await expect(win.locator('.row[data-id="39"]')).toBeInViewport({ ratio: 1 });
	await expect(last).toBeFocused();
	await expect(win.locator("#page-2")).toHaveAttribute("aria-current", "page");
	await d.close();
});

test("move, delete and recover ordered subtrees", {
	timeout: 60000,
}, async (t) => {
	const {
		profile,
		database,
		launch,
		close,
		shot,
		rows,
		title,
		body,
		create,
		saved,
		retry,
		requestClose,
		resize,
	} = desktop(t);
	const original = [
		[1, "a", "Atlas", "Overview", null],
		[3, "b", "Workbench", "Projects", null],
		[4, "c", "Review", "Original", 1],
		[6, "d", "Notes", "Initial", 4],
		[9, "e", "Review", "Other", 3],
		[10, "f", "Drafts", "Ideas", null],
	];
	const db = seedTree(t, profile, database, original);
	const all = () =>
		db
			.prepare("SELECT id,token,title,body,parent_id FROM pages ORDER BY id")
			.all()
			.map(Object.values);
	let win = await launch();
	await win.locator("button.page").first().click();
	const row = (id) => win.locator(`#page-${id}`);
	const order = async (...ids) =>
		expect
			.poll(() =>
				rows().evaluateAll((nodes) => nodes.map((n) => Number(n.id.slice(5)))),
			)
			.toEqual(ids);
	const drag = async (from, to, y = 14) =>
		row(from).dragTo(row(to), { targetPosition: { x: 12, y } });
	const undo = () => win.getByRole("button", { name: /Undo deletion/ });
	await order(1, 4, 6, 3, 9, 10);
	assert.deepEqual(all(), original);
	await row(6).click();
	await expect(body()).toHaveText("Initial");
	await body().press("Control+End");
	await win.keyboard.insertText(" edits");
	await row(4).hover();
	await win.mouse.down();
	const target = await row(3).boundingBox();
	await win.mouse.move(target.x + 14, target.y + 14, { steps: 8 });
	await win.mouse.move(target.x + 16, target.y + 14);
	await expect(win.locator('[data-drop="inside"]')).toHaveAttribute(
		"data-id",
		"3",
	);
	await shot("drag");
	await win.mouse.up();
	await order(1, 3, 9, 4, 6, 10);
	await expect(row(4)).toBeFocused();
	await expect(row(6)).toHaveAttribute("aria-current", "page");
	original[2][4] = 3;
	original[3][3] = "Initial edits";
	assert.deepEqual(all(), original);
	await drag(3, 6);
	await drag(4, 6, 2);
	await order(1, 3, 9, 4, 6, 10);
	await drag(4, 9, 2);
	await order(1, 3, 4, 6, 9, 10);
	await drag(4, 1, 26);
	await order(1, 4, 6, 3, 9, 10);
	await row(4).press("Alt+ArrowDown");
	await order(1, 3, 9, 4, 6, 10);
	await row(4).press("Alt+ArrowRight");
	await expect.poll(() => all()[2][4]).toBe(3);
	await expect(
		win.locator("li:has(> .row > #page-3) > ul > li > .row > #page-4"),
	).toBeVisible();
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"false",
	);
	await row(4).press("Alt+ArrowUp");
	await order(1, 3, 4, 6, 9, 10);
	await row(4).press("Alt+ArrowLeft");
	await order(1, 3, 9, 4, 6, 10);
	await row(4).click({ button: "right" });
	const menu = () => win.getByRole("dialog");
	await expect(menu()).toBeVisible();
	await shot("menu");
	await resize(560, 360);
	await expect(menu()).toBeInViewport({ ratio: 1 });
	await resize(1120, 760);
	await menu()
		.getByRole("button", { name: /Indent/ })
		.click();
	await expect.poll(() => all()[2][4]).toBe(3);
	await close();
	win = await launch();
	await order(1, 3, 9, 4, 6, 10);
	assert.deepEqual(all(), original);
	await row(6).click();
	await expect(body()).toHaveText("Initial edits");
	await shot("moved");
	await row(4).press("Shift+F10");
	await menu()
		.getByRole("button", { name: /Delete subtree/ })
		.click();
	await confirmDelete(win);
	await order(1, 3, 9, 10);
	await expect(row(10)).toBeFocused();
	await expect(title()).toHaveValue("Drafts");
	await shot("undo");
	await close();
	win = await launch();
	await order(1, 3, 9, 10);
	await undo().click();
	await order(1, 3, 9, 4, 6, 10);
	await expect(row(4)).toBeFocused();
	assert.deepEqual(all(), original);
	await resize(580, 420);
	await row(9).press("Delete");
	await confirmDelete(win);
	await order(1, 3, 4, 6, 10);
	await expect(row(4)).toBeFocused();
	await row(4).press("Control+z");
	await order(1, 3, 9, 4, 6, 10);
	await expect(row(9)).toBeFocused();
	await row(9).click({ button: "right" });
	await shot("menu-narrow");
	await win.keyboard.press("Escape");
	await expect(menu()).toHaveCount(0);

	db.exec("BEGIN IMMEDIATE");
	await row(9).press("Alt+ArrowDown");
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	await requestClose();
	await expect(win.getByRole("alert")).toContainText("move");
	await order(1, 3, 9, 4, 6, 10);
	await shot("failed-move");
	db.exec("ROLLBACK");
	await retry();
	await order(1, 3, 4, 6, 9, 10);
	await row(6).click();
	await expect(body()).toHaveText("Initial edits");
	db.exec("BEGIN IMMEDIATE");
	await body().press("Control+End");
	await win.keyboard.insertText(" pending");
	await row(4).press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(body()).toContainText("pending");
	await order(1, 3, 4, 6, 9, 10);
	db.exec("ROLLBACK");
	await retry();
	await saved();
	db.exec("BEGIN IMMEDIATE");
	await row(4).press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("deletion");
	await order(1, 3, 4, 6, 9, 10);
	db.exec("ROLLBACK");
	await retry();
	await order(1, 3, 9, 10);
	db.exec("BEGIN IMMEDIATE");
	await undo().click();
	await expect(win.getByRole("alert")).toContainText("restore");
	await order(1, 3, 9, 10);
	db.exec("ROLLBACK");
	await retry();
	await order(1, 3, 4, 6, 9, 10);
	original[3][3] += " pending";
	assert.deepEqual(all(), original);
	await row(3).press("Delete");
	await confirmDelete(win);
	await order(1, 10);
	await row(10).press("Delete");
	await confirmDelete(win);
	await order(1);
	await expect(row(1)).toBeFocused();
	await row(1).press("Delete");
	await confirmDelete(win);
	await order();
	await expect(win.locator("#new-page")).toBeFocused();
	await win.keyboard.press("Control+z");
	await order(1);
	await create();
	await expect(title()).toBeFocused();
	await undo().click();
	await order(1, 10, 11);
	await undo().click();
	await order(1, 3, 4, 6, 9, 10, 11);
	await close();
});

test("only the space below the tree accepts a root-end drop", async (t) => {
	const { launch, create, title, rows, close, resize } = desktop(t);
	let win = await launch();
	await resize(580, 360);
	await create();
	await title().fill("Atlas");
	const nav = () => win.getByRole("navigation");
	const root = () => win.locator("#page-1");
	await root().hover();
	await win.getByRole("button", { name: "More actions for Atlas" }).click();
	await win.getByRole("button", { name: "Add child", exact: true }).click();
	await expect(title()).toHaveValue("");
	await title().fill("Child");
	for (let i = 0; i < 10; i++) {
		await create();
		await expect(rows()).toHaveCount(i + 3);
	}
	await nav().evaluate((el) => {
		el.scrollTop = 0;
	});
	const child = win.locator("#page-2");
	const y = (await child.boundingBox()).y - (await nav().boundingBox()).y + 14;
	await root().hover();
	await win.mouse.down();
	const box = await nav().boundingBox();
	await win.mouse.move(box.x + 3, box.y + y, { steps: 8 });
	await win.mouse.move(box.x + 4, box.y + y);
	await expect(nav()).not.toHaveAttribute("data-end", "true");
	await win.mouse.up();
	await close();
	win = await launch();
	await expect(rows().first()).toHaveText("Atlas");

	await win
		.getByRole("button", { name: "Fill sidebar with Nodes", exact: true })
		.click();
	await win.locator(".rail").evaluate(async (rail) => {
		await Promise.all(
			rail.getAnimations({ subtree: true }).map((a) => a.finished),
		);
	});
	const space = await nav().boundingBox();
	const tree = await nav().locator("ul").first().boundingBox();
	const bottom = tree.y + tree.height - space.y;
	assert.ok(bottom < space.height);
	await root().dragTo(nav(), {
		targetPosition: { x: 50, y: (bottom + space.height) / 2 },
	});
	await expect(rows().last()).toHaveText("Child");
	await expect(rows().nth(10)).toHaveText("Atlas");
	await close();
});

test("page menu cannot target a pending deletion", async (t) => {
	const { launch, create, title, saved, rows, database, close } =
		sharedEditor(t);
	const win = await launch();
	for (const name of ["A", "B"]) {
		await create();
		await expect(title()).toBeFocused();
		await title().fill(name);
		await saved();
	}
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec("BEGIN IMMEDIATE");
	await rows().first().press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	await expect(rows().first()).toBeFocused();
	await win.keyboard.press("Shift+F10");
	await expect(win.getByRole("dialog")).toHaveCount(0);
	await rows().first().click({ button: "right" });
	db.exec("ROLLBACK");
	await expect(rows()).toHaveText(["B"]);
	await expect(win.getByRole("dialog")).toHaveCount(0);
	await expect(rows().first()).toBeFocused();
	const editor = win.getByRole("textbox", { name: "Markdown" });
	await editor.focus();
	await win.keyboard.insertText("Temporary");
	await expect(editor).toHaveText("Temporary");
	await editor.press("Control+z");
	await expect(editor.locator(".cm-placeholder")).toBeVisible();
	await expect(rows()).toHaveText(["B"]);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(rows()).toHaveText(["A", "B"]);
	await close();
});

test("Go to anything ranks exact and partial page numbers before matching titles", async (t) => {
	const { launch, profile, database, title, close, shot } = sharedEditor(t);
	seedTree(t, profile, database, [
		[1, "a", "Release 17", "", null, 0],
		[1170, "b", "Follow-up", "", 1, 1],
		[117, "c", "Research", "", 1, 2],
		[170, "d", "Updates 17", "", 1, 3],
		[17, "e", "Plan", "", 1, 4],
	]);
	const win = await launch();
	await win.getByRole("button", { name: "Collapse Release 17" }).click();
	await win.keyboard.press("Control+k");
	const input = win.getByRole("dialog").getByRole("textbox");
	const ids = win.locator(".matches small");
	const selected = win.locator(".matches .highlight small");
	await input.fill("17");
	await expect(ids).toHaveText(["#17", "#170", "#117", "#1170", "#1"]);
	await expect(selected).toHaveText("#17");
	await input.press("ArrowDown");
	await expect(selected).toHaveText("#170");
	await input.fill("#17");
	await expect(ids).toHaveText(["#17", "#170", "#117", "#1170"]);
	await expect(selected).toHaveText("#17");
	await shot("page-number");
	await input.press("Enter");
	await expect(title()).toHaveValue("Plan");
	await close();
});

test("tabs, Go to anything and history track moved descendants across restart and undo", async (t) => {
	const { launch, profile, database, title, body, resize, shot, close } =
		desktop(t);
	const label = "Implementation and verification";
	const db = seedTree(t, profile, database, [
		[1, "a", "Atlas", "overview", null],
		[2, "b", label, "Tokens", 1],
		[3, "c", "Session audit", "Race", 2],
		[4, "d", "Workbench", "Planning", null],
		[5, "e", label, "Packaging", 4],
		[6, "f", "Personal", "Independent", null],
		[7, "g", "Reading list", "Links", 6],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const tabs = () => win.getByRole("tab");
	const recent = () => win.getByRole("tablist", { name: "Recent nodes" });
	const row = (id) => win.locator(`#page-${id}`);
	const button = (name) => win.getByRole("button", { name, exact: true });
	const selected = async (id, text) => {
		await expect(row(id)).toHaveAttribute("aria-current", "page");
		await expect(body()).toHaveText(text);
		await expect(win.getByRole("tab", { selected: true })).toHaveAttribute(
			"title",
			new RegExp(`#${id}$`),
		);
		await expect(win.locator(".tab.current")).toBeInViewport({ ratio: 1 });
		await expect(win.locator(".frame-top [role=tab]")).toHaveCount(0);
		await expect
			.poll(() =>
				recent().evaluate(
					(list) =>
						list.querySelector(".current").getBoundingClientRect().top -
						list.getBoundingClientRect().top,
				),
			)
			.toBe(0);
	};
	await row(3).click({ button: "middle" });
	await row(3).click({ button: "middle" });
	await expect(tabs()).toHaveText(["Atlas", "Session audit"]);
	await selected(1, "overview");
	await button("Collapse Personal").click();
	await button("Collapse Workbench").click();
	await body().focus();
	await win.keyboard.press("Control+k");
	const input = () => win.getByRole("textbox", { name: "Go to a space" });
	await expect(input()).toBeFocused();
	await input().fill("IMPLE");
	const results = () => win.getByRole("dialog").locator(".matches button");
	await expect(results()).toHaveCount(2);
	await expect(results().last()).toContainText("Workbench");
	await win.keyboard.press("ArrowDown");
	await shot("quick-open");
	await win.keyboard.press("Enter");
	await selected(5, "Packaging");
	await row(2).click();
	await button("Back").click();
	await selected(5, "Packaging");
	await button("Back").click();
	await selected(1, "overview");
	await button("Forward").click();
	await selected(5, "Packaging");
	await button("Forward").click();
	await selected(2, "Tokens");
	await button("Back").click();
	await tabs().nth(1).click();
	await selected(3, "Race");
	await expect(button("Forward")).toBeDisabled();
	await title().fill("Session reliability");
	await row(2).press("Alt+ArrowLeft");
	await expect(win.getByRole("tab", { selected: true })).toHaveAttribute(
		"title",
		/^Implementation and verification.*Session reliability · #3$/,
	);
	await selected(3, "Race");
	await expect(tabs()).toHaveText([
		"Atlas",
		"Session reliability",
		label,
		label,
	]);
	await shot("tabs");
	await resize(560, 360);
	await tabs().last().click();
	await selected(2, "Tokens");
	await shot("tabs-narrow");
	await row(3).click();
	await button("Go to anything").click();
	await input().fill("reading");
	await expect(results()).toHaveCount(1);
	await shot("search-narrow");
	await win.keyboard.press("Escape");
	await close();
	for (let i = 0; i < 2; i++) {
		win = await reopenTab(await launch(), 1);
		await selected(3, "Race");
		await expect(title()).toHaveValue("Session reliability");
		await expect(tabs()).toHaveText([
			"Atlas",
			"Session reliability",
			label,
			label,
		]);
		await expect(button("Expand Personal")).toBeVisible();
		await expect(row(7)).toHaveCount(0);
		if (i === 0) await close();
	}
	await row(2).press("Delete");
	await confirmDelete(win);
	await expect(tabs()).toHaveText(["Atlas", label, "Workbench"]);
	await selected(4, "Planning");
	await button("Go to anything").click();
	await input().fill("Session reliability");
	await expect(results()).toHaveCount(0);
	await win.keyboard.press("Escape");
	await close();
	win = await launch();
	await expect(tabs()).toHaveText(["Atlas", label, "Workbench"]);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await selected(2, "Tokens");
	await expect(tabs()).toHaveText([
		"Atlas",
		"Session reliability",
		label,
		label,
		"Workbench",
	]);
	await tabs().nth(1).click();
	await selected(3, "Race");
	await tabs().nth(2).click();
	await selected(5, "Packaging");
	await win.keyboard.press("Control+w");
	await selected(2, "Tokens");
	await close();
	assert.equal(
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id,
		null,
	);
});

test("Recent nodes scroll independently, resize and remember visit order", async (t) => {
	const d = desktop(t);
	seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 18 }, (_, i) => [
			i + 1,
			`node${i}`,
			`Node ${i + 1}`,
			"",
			null,
		]),
	);
	let win = await d.launch();
	const region = () =>
		win.getByRole("region", { name: "Recent nodes", exact: true });
	const list = () => region().locator(".rail-items");
	const top = () => region().getByRole("tab", { name: "Node 3", exact: true });
	for (let i = 1; i <= 18; i++) await win.locator(`#page-${i}`).click();
	const tree = win.getByRole("navigation");
	const before = await tree.evaluate((el) => el.scrollTop);
	await top().scrollIntoViewIfNeeded();
	await expect
		.poll(() => list().evaluate((el) => el.scrollTop))
		.toBeGreaterThan(0);
	assert.equal(await tree.evaluate((el) => el.scrollTop), before);
	await top().click();
	await expect(region().getByRole("tab")).toHaveCount(18);
	await expect(top()).toBeInViewport({ ratio: 1 });
	const divider = region().getByRole("button", {
		name: "Resize above Recent nodes",
	});
	const box = await divider.boundingBox();
	const height = (await list().boundingBox()).height;
	await win.mouse.move(box.x + 20, box.y + 3);
	await win.mouse.down();
	await win.mouse.move(box.x + 20, box.y - 47);
	await win.mouse.up();
	await expect
		.poll(async () => (await list().boundingBox()).height)
		.toBeGreaterThan(height + 35);
	await d.close();
	win = await d.launch();
	await expect(top()).toBeInViewport({ ratio: 1 });
	await expect
		.poll(async () =>
			Math.abs((await top().boundingBox()).y - (await list().boundingBox()).y),
		)
		.toBeLessThan(2);
	await d.close();
});
