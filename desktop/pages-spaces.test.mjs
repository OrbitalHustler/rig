import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import {
	desktop,
	plannedFolder,
	seeDesktop,
	seedTree,
	sharedDaemon,
	sharedEditor,
	stopTrial,
	trial,
} from "./fixture-pages.mjs";

test("Nodes counts Markdown tasks, shares the menu and returns to the folded branch", async (t) => {
	const d = sharedEditor(t);
	seedTree(t, d.profile, d.database, [
		[
			1,
			"a",
			"Coast",
			"## Coast\n\nCheck `wind`\n\n- [ ] a\n- [x] b\n\n~~~\n- [ ] sample\n~~~",
			null,
		],
		[2, "b", "Cliff", "- [ ] c\n- [ ] d", 1],
	]);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await button("Nodes").click();
	const list = win.locator(".nodes");
	await expect(list.locator("li > small")).toHaveText(["1 to do", "2 to do"]);
	await button("Fold Coast").click();
	await expect(list.locator("li > small")).toHaveText("3 to do");
	await button("Hide Nodes").click();
	await button("Actions for Coast").click();
	await expect(button("Add child")).toBeVisible();
	await win.keyboard.press("Escape");
	await list.getByRole("link", { name: "Coast" }).click();
	await expect(d.title()).toHaveValue("Coast");
	const lines = win.locator(".editor .cm-line");
	await expect(lines.first()).toHaveText("## Coast");
	await expect(lines.first().locator("span").first()).toHaveCSS(
		"font-family",
		/Source Serif/,
	);
	await expect(lines.nth(2)).toHaveCSS("font-family", /DashboardInter/);
	await expect(lines.nth(2)).toHaveCSS("font-size", "16px");
	await expect(lines.nth(2).getByText("wind", { exact: true })).toHaveCSS(
		"font-family",
		/monospace/,
	);
	const number = button("Copy node number 1");
	await number.click();
	await expect(number).toHaveText("Copied");
	await d.body().press("Control+End");
	await d.body().press("Control+v");
	await expect(d.body()).toContainText("~~~1");
	await d.body().press("Control+z");
	await d.saved();
	await button("Back").click();
	await expect(button("Unfold Coast")).toBeVisible();
	await button("New conversation on Coast").click();
	await expect(win.locator(".node-start textarea")).toBeFocused();
	await d.close();
});

test("one conversation fits the sidebar without a scrollbar", async (t) => {
	const { d, win, publish, initial, rows } = await seeDesktop(t);
	await publish({ ...initial, rows: [rows[0]] });
	const items = win.locator(
		'.rail section[aria-label="Conversations"] .rail-items',
	);
	await expect(items.locator(".rail-row")).toHaveCount(1);
	assert.equal(
		await items.evaluate((el) => el.scrollHeight - el.clientHeight),
		0,
	);
	await expect(win.locator('.rail section[aria-label="Spaces"]')).toBeVisible();
	await d.close();
});

for (const volume of ["few", "many"])
	test(`real frame keeps place with ${volume} records`, async (t) => {
		const { d, win, button } = await seeDesktop(t, volume);
		const side = win.locator(".rail");
		const chat = side.locator('button[title^="Map the cliffs #1"]');
		const shot = async (name, width) => {
			await win.evaluate(() => document.fonts.ready.then(() => true));
			await expect(button("Close window")).toBeInViewport({ ratio: 1 });
			assert.equal(
				await win.evaluate(() => document.documentElement.scrollWidth),
				width,
			);
			await d.shot(`${volume}-${name}-${width}`);
		};
		for (const w of [1440, 1120, 760]) {
			await d.resize(w, w === 1440 ? 900 : 760);
			await button("Conversations").click();
			await shot("conversations", w);
			await button("Nodes").click();
			await shot("nodes", w);
			await win.locator(".node-title a").first().click();
			const editor = win.locator(".editor");
			await expect(d.title()).toHaveValue("Coastal walks");
			await shot("node", w);
			const box = await editor.boundingBox();
			await win.locator(".session-open").first().click();
			await expect(button("Journal")).toBeVisible();
			await expect(win.locator(".read-log")).toContainText("25 miles");
			await expect(win.locator(".composer .write-send")).toBeInViewport({
				ratio: 1,
			});
			await shot("beside", w);
			const draft = win.getByRole("textbox", { name: "Message" });
			await draft.fill("Walk at low tide");
			assert.deepEqual(await editor.boundingBox(), box);
			await expect(
				win.locator(".conversation-item[data-open=true] .chat"),
			).toHaveCount(1);
			await expect(win.locator(".here .chat .chat-bar")).toHaveCount(0);
			await button("Open in middle").click();
			await expect(win.locator(".chat")).toHaveAttribute("data-middle", "true");
			await shot("chat", w);
			const history = win.locator(".chat .read-log");
			await history.evaluate((e) => {
				e.scrollTop = 47;
				e.dispatchEvent(new Event("scroll"));
			});
			const top = await history.evaluate((e) => e.scrollTop);
			assert.ok(top > 0);
			await expect(draft).toHaveValue("Walk at low tide");
			await button("Conversations").click();
			await button("Back").click();
			await expect.poll(() => history.evaluate((e) => e.scrollTop)).toBe(top);
			await button("Back").click();
			await expect(win.locator(".chat")).toHaveAttribute(
				"data-middle",
				"false",
			);
			await expect(draft).toHaveValue("Walk at low tide");
			await draft.fill("");
			await button("Close conversation").click();
			assert.deepEqual(await editor.boundingBox(), box);
			await chat.click({ button: "middle" });
			await expect(d.title()).toHaveValue("Coastal walks");
			await chat.click();
			await expect(win.getByRole("tab", { selected: true })).toHaveText(
				"Map the cliffs",
			);
			await expect(
				win.getByRole("tab", { name: "Map the cliffs" }),
			).toHaveCount(1);
			await button("Back").click();
		}
		await d.close();
		const reopened = await d.launch();
		await expect(
			reopened.getByRole("tab", { name: "Map the cliffs" }),
		).toHaveCount(1);
		await expect(d.title()).toHaveCount(0);
		await d.close();
	});

test("frame buttons stay reachable with overflowing tabs and close still drains", async (t) => {
	const d = desktop(t);
	const db = seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 9 }, (_, i) => [
			i + 1,
			String(i),
			`Long title for tab ${i + 1}`,
			"",
			null,
		]),
	);
	const win = await d.launch(d.profile, undefined, [560, 360]);
	for (const row of await d.rows().all()) await row.click();
	const button = (name) => win.getByRole("button", { name, exact: true });
	// Headless Ozone has no window manager. Observe the native calls at its boundary.
	const calls = await d.evaluateHandle(({ BrowserWindow }) => {
		const window = BrowserWindow.getAllWindows()[0],
			log = [];
		window.minimize = () => log.push("minimize");
		window.maximize = () => log.push("maximize");
		window.isMaximized = () => log.at(-1) === "maximize";
		window.unmaximize = () => log.push("restore");
		return log;
	});
	for (const name of [
		"Minimize",
		"Maximize or restore",
		"Maximize or restore",
	]) {
		await expect(button(name)).toBeInViewport({ ratio: 1 });
		await button(name).click();
	}
	await expect
		.poll(() => calls.jsonValue())
		.toEqual(["minimize", "maximize", "restore"]);
	db.exec(
		"CREATE TRIGGER reject_frame BEFORE INSERT ON frame BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	await button("Close window").click();
	await expect(win.getByRole("alert")).toContainText("layout save");
	db.exec("DROP TRIGGER reject_frame");
	await d.retry();
	await d.close();
});

test("Go to anything adds background tabs without changing the node or Forward", async (t) => {
	const d = sharedEditor(t);
	seedTree(
		t,
		d.profile,
		d.database,
		["Forest", "Village", "Shore", "Mountain"].map((name, i) => [
			i + 1,
			String(i),
			name,
			"",
			null,
		]),
	);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await win.locator("#page-1").click();
	await win.locator("#page-2").click();
	await button("Back").click();
	for (const [name, gesture] of [
		["Shore", { modifiers: ["Control"] }],
		["Mountain", { button: "middle" }],
	]) {
		await win.keyboard.press("Control+k");
		await win.locator(".finder input").fill(name);
		await win
			.locator(".matches button")
			.filter({ hasText: name })
			.click(gesture);
		await expect(win.getByRole("dialog")).toHaveCount(0);
		await expect(win.getByRole("tab", { name })).toBeVisible();
		await expect(d.title()).toHaveValue("Forest");
		await expect(button("Forward")).toBeEnabled();
	}
	await button("Forward").click();
	await expect(d.title()).toHaveValue("Village");
	await d.close();
});

test("closing the last chat returns to Conversations", async (t) => {
	const { win, d, button } = await seeDesktop(t, "few");
	await win.locator('.rail-row[title^="Map the cliffs #1"]').click();
	await expect(win.getByRole("tab", { selected: true })).toHaveText(
		"Map the cliffs",
	);
	await win.keyboard.press("Alt+w");
	await expect(button("Conversations")).toHaveAttribute("aria-current", "true");
	await expect(win.getByRole("tab")).toHaveCount(0);
	await d.close();
});

for (const volume of ["few", "many"])
	test(`space membership and independent tabs with ${volume} records`, async (t) => {
		const { d, win, button } = await seeDesktop(t, volume);
		const spaces = win.locator('section[aria-label="Spaces"]');
		const all = spaces.getByRole("button", {
			name: "All of this computer",
			exact: true,
		});
		const scope = spaces.getByRole("button", { name: "Walks", exact: true });
		await win.locator("#page-3").click();
		await button("New space").click();
		const dialog = win.getByRole("dialog");
		await dialog.getByLabel("Name of the space").fill("Walks");
		await dialog
			.getByRole("checkbox", { name: "Coastal walks", exact: true })
			.check();
		await expect(
			dialog.getByRole("checkbox", { name: "Distances" }),
		).toBeDisabled();
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await expect(dialog.getByRole("button", { name: "Done" })).toBeInViewport(
				{ ratio: 1 },
			);
			const summary = dialog.locator(".space-edit > section").last();
			await expect(summary).toContainText("and 1 below it");
			// Both inventories have ten links. Only the dashboard snapshot is smaller.
			await expect(summary.locator(".pick")).toHaveCount(9);
			await expect(summary).toContainText("2 more");
			await d.shot(`${volume}-editor-${width}`);
		}
		await dialog.getByRole("button", { name: "Done" }).click();
		await expect(scope).toHaveAttribute("aria-current", "true");
		await expect(d.rows()).toHaveText(["Coastal walks", "Distances"]);
		await expect(win.getByRole("tab")).toHaveCount(0);
		await expect(scope).toHaveAttribute(
			"title",
			volume === "few"
				? "Walks · 3 need you · 0 working"
				: "Walks · 4 need you · 6 working",
		);
		await expect(
			win.locator('.rail section[aria-label="Conversations"] .rail-row'),
		).toHaveCount(volume === "few" ? 3 : 10);
		await expect(button("Conversations")).toHaveAttribute(
			"aria-current",
			"true",
		);
		await win.locator("#page-1").click();
		await win.getByRole("tab", { name: "Coastal walks" }).dblclick();
		const field = win.getByLabel("Tab name", { exact: true });
		await field.fill("Route");
		await field.press("Enter");
		await expect(win.getByRole("tab", { name: "Route" })).toBeVisible();
		await all.click();
		await expect(d.title()).toHaveValue("Distances");
		await win.evaluate(() =>
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "@",
					code: "Digit2",
					altKey: true,
					shiftKey: true,
					bubbles: true,
					cancelable: true,
				}),
			),
		);
		await expect(scope).toHaveAttribute("aria-current", "true");
		await win.keyboard.press("Alt+Shift+ArrowUp");
		await expect(all).toHaveAttribute("aria-current", "true");
		await win.keyboard.press("Alt+Shift+ArrowDown");
		await expect(d.title()).toHaveValue("Coastal walks");
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await button("Nodes").click();
			await expect(win.locator(".node-title a")).toHaveCount(2);
			await d.shot(`${volume}-scope-nodes-${width}`);
			await button("Conversations").click();
			await expect(button("Done Map the cliffs #1")).toBeVisible();
			await d.shot(`${volume}-scope-chats-${width}`);
		}
		await win.getByRole("tab", { name: "Route" }).click();
		await d.body().click();
		await win.keyboard.press("Control+End");
		await d.close();
		const next = await d.launch();
		await expect(
			next.getByRole("tab", { name: "Route", selected: true }),
		).toBeVisible();
		await expect(d.title()).toHaveValue("Coastal walks");
		await expect(d.body()).toBeFocused();
		await next.keyboard.insertText("Trail");
		await expect(d.body()).toContainText("Trail");
		await d.saved();
		await next.getByRole("button", { name: "Edit Walks" }).click();
		for (const name of ["Remove space", "Confirm removal"])
			await next.getByRole("button", { name }).click();
		await expect(d.title()).toHaveValue("Distances");
		await expect(
			next.getByRole("button", { name: "Walks", exact: true }),
		).toHaveCount(0);
		await d.close();
	});

test("starting without a node saves the destination before launch, even across a crash", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const db = seedTree(t, d.profile, d.database, [
		[1, "root", "Atlas", "", null],
	]);
	let w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await click("New space");
	await w.getByLabel("Name of the space").fill("Loose");
	await click("Done");
	await click("All conversations");
	await click("+ New");
	await click("New Codex");
	await plannedFolder(w, d.profile);
	db.exec(
		"CREATE TRIGGER refuse BEFORE INSERT ON frame BEGIN SELECT RAISE(ABORT,'blocked'); END",
	);
	await click("Start Codex");
	await expect(w.getByRole("alert")).toContainText("layout");
	assert.equal(daemon.threads.size, 0);
	db.exec("DROP TRIGGER refuse");
	await d.retry();
	await expect(w.getByRole("alert")).toHaveCount(0);
	await click("Start Codex");
	await expect(w.locator(".session-open")).toContainText("No node");
	await d.crash();
	w = await d.launch();
	await expect(w.locator(".session-open")).toContainText("No node");
	await click("All of this computer");
	await click("All conversations");
	await expect(w.locator(".session-open")).toHaveCount(1);
	assert.equal(daemon.threads.size, 1);
	await d.close();
});

test("a space follows a moved branch, and an outside visit never adds it", async (t) => {
	const d = sharedEditor(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Island", "", null],
		[2, "b", "Bay", "", 1],
		[3, "c", "Village", "", null],
	]);
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await w.locator("#page-1").click({ button: "right" });
	await w
		.getByRole("dialog")
		.getByRole("button", { name: "New space" })
		.click();
	await expect(d.rows()).toHaveText(["Island", "Bay"]);
	await w.keyboard.press("Control+k");
	await w.locator(".finder input").fill("Village");
	await w.locator(".matches button").filter({ hasText: "Village" }).click();
	await expect(d.title()).toHaveValue("Village");
	await click("Nodes");
	await expect(w.locator(".node-title a")).toHaveText(["Island", "Bay"]);
	await click("All of this computer");
	await w.locator("#page-2").press("Alt+ArrowLeft");
	await expect(
		w.locator("#page-1").locator("../..").locator("#page-2"),
	).toHaveCount(0);
	await w.locator("#page-1").click({ button: "right" });
	await click("Go to its space");
	await expect(d.rows()).toHaveText(["Island"]);
	await expect(w.locator(".node-title a")).toHaveText(["Island"]);
	await expect(w.getByRole("tab")).toHaveText(["Island", "Village"]);
	await d.close();
});

test("space and tab edits survive a Core outage", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "Island", "", null]]);
	const w = await d.launch();
	const button = (name) => w.getByRole("button", { name, exact: true });
	const offline = async () => {
		await stopTrial(d.profile, "SIGKILL");
		await expect(w.locator("footer")).toContainText("Reconnecting");
	};
	await button("New space").click();
	const name = w.getByLabel("Name of the space");
	await name.fill("Voyage");
	const pick = w.getByRole("checkbox", { name: "Island", exact: true });
	await pick.check();
	await offline();
	await expect(button("Done")).toBeDisabled();
	await expect(pick).toBeChecked();
	await expect(name).toHaveValue("Voyage");
	trial(d.profile, d.home);
	await button("Done").click({ timeout: 10000 });
	await w.locator("#page-1").click();
	await w.getByRole("tab", { name: "Island" }).dblclick();
	const field = w.getByLabel("Tab name", { exact: true });
	await field.fill("Route");
	await offline();
	await field.press("Enter");
	await expect(w.getByRole("tab", { name: "Route" })).toBeVisible();
	await expect(w.locator("footer")).toContainText("layout");
	trial(d.profile, d.home);
	await expect(w.locator("footer")).not.toContainText("Reconnecting", {
		timeout: 10000,
	});
	await d.retry();
	await d.close();
	const next = await d.launch();
	await expect(next.getByRole("tab", { name: "Route" })).toBeVisible();
	await d.close();
});

test("indent by menu and keyboard skips hidden siblings in a space", async (t) => {
	const d = sharedEditor(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Island", "", null],
		[2, "b", "Bay", "", null],
		[3, "c", "Village", "", null],
	]);
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await click("New space");
	await w.getByLabel("Name of the space").fill("Voyage");
	for (const name of ["Island", "Village"])
		await w.getByRole("checkbox", { name, exact: true }).check();
	await click("Done");
	const village = w.locator("#page-3");
	const child = w.locator("#page-1").locator("../..").locator("#page-3");
	for (const menu of [false, true]) {
		await expect(d.rows()).toHaveText(["Island", "Village"]);
		if (menu) {
			await village.click({ button: "right" });
			await w.getByRole("button", { name: /^Indent/ }).click();
		} else await village.press("Alt+ArrowRight");
		await expect(child).toHaveCount(1);
		await click("All of this computer");
		await expect(d.rows()).toHaveText(["Island", "Village", "Bay"]);
		await village.press("Alt+ArrowLeft");
		await expect(child).toHaveCount(0);
		await village.press("Alt+ArrowDown");
		await expect(d.rows()).toHaveText(["Island", "Bay", "Village"]);
		await click("Voyage");
	}
	await d.close();
});

for (const volume of ["few", "many"])
	test(`pins, held chat, Also open and tab undo with ${volume} records`, async (t) => {
		const { win: w, d, button } = await seeDesktop(t, volume);
		const rail = w.locator(".rail");
		const map = rail.locator('button[title^="Map the cliffs #1"]');
		const pin = rail.getByRole("button", {
			name: "Pin Map the cliffs",
			exact: true,
		});
		await map.scrollIntoViewIfNeeded();
		const before = await map.boundingBox();
		await map.hover();
		await expect(pin.locator("..")).toHaveCSS("opacity", "1");
		assert.deepEqual(await map.boundingBox(), before);
		await pin.click();
		const pins = w.locator(".pins");
		await pins.locator("div").first().hover();
		await pins.getByRole("button", { name: "Hold Map the cliffs" }).click();
		const held = w.locator(".held");
		await expect(held.locator(".read-log")).toContainText("25 miles");
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await d.shot(`${volume}-held-${width}`);
		}
		await rail.locator('button[title^="Find a walking route #2"]').click();
		const middle = w.locator(".document");
		await expect(middle.locator(".read-log").last()).toContainText("25 miles");
		await held.getByRole("textbox", { name: "Message" }).fill("Keep walking");
		await middle
			.getByRole("textbox", { name: "Message" })
			.fill("Find a bridge");
		await button("Pinned").press("Enter");
		await expect(pins).toBeVisible();
		await d.shot(`${volume}-pin-menu`);
		await pins.locator("div").first().hover();
		await pins.getByRole("button", { name: "Release Map the cliffs" }).click();
		await w.keyboard.press("Escape");
		await expect(pins).toBeHidden();
		const right = w.locator(".companions");
		const node = right.getByRole("button", {
			name: "Coastal walks",
			exact: true,
		});
		await node.click();
		await right
			.locator(".neighbors")
			.getByText("Map the cliffs", { exact: true })
			.click();
		await expect(right).toContainText("Also open");
		await expect(right).toContainText("from Coastal walks");
		await expect(
			right.locator(".companion[data-open=true] .companion-heading .db-badge"),
		).toHaveCount(1);
		await expect(
			right.locator(".companion[data-open=true] .neighbors"),
		).toHaveCount(0);
		await expect(right.getByRole("textbox", { name: "Message" })).toHaveValue(
			"Keep walking",
		);
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			for (const pane of [right, middle])
				await expect(pane.locator(".composer .write-send")).toBeInViewport({
					ratio: 1,
				});
			await d.shot(`${volume}-also-${width}`);
		}
		await w.locator("#page-3").click();
		await button("Close Find a walking route").click();
		await button("Undo").click();
		await expect(d.title()).toHaveValue("Distances");
		await w.getByRole("tab", { name: "Find a walking route" }).click();
		await expect(right).toContainText("from Coastal walks");
		await expect(middle.getByRole("textbox", { name: "Message" })).toHaveValue(
			"Find a bridge",
		);
		for (const name of [
			"Plan the return",
			"Check train times",
			"Review the draft",
		]) {
			await right
				.getByRole("button", { name: "from Coastal walks", exact: true })
				.first()
				.click();
			await right
				.locator(".neighbors")
				.getByText(name, { exact: true })
				.click();
		}
		await expect(right.locator(".from")).toHaveCount(3);
		await right.getByRole("button", { name: "1 more" }).click();
		await expect(right.locator(".from")).toHaveCount(4);
		await right.locator(".from").first().click();
		await right.getByRole("button", { name: "Close all" }).click();
		await expect(right.locator(".cm-content")).toBeVisible();
		await expect(right).not.toContainText("Also open");
		await d.close();
		const next = await d.launch();
		await expect(next.locator(".pins")).toContainText("Map the cliffs");
		await d.close();
	});

test("a node moves from middle to beside and held with one editor and one undo history", async (t) => {
	const { win: w, button, d } = await seeDesktop(t, "few");
	await w.locator("#page-1").click();
	await d.body().press("Control+End");
	await w.keyboard.insertText(" dock");
	await expect(w.locator("footer output")).toHaveText("Saved");
	await w.locator(".session-open").first().click();
	await button("Open in middle").click();
	const right = w.locator(".companions");
	await right
		.getByRole("button", { name: "Coastal walks", exact: true })
		.click();
	await expect(w.locator(".cm-content")).toHaveCount(1);
	await right.locator(".cm-content").press("Control+z");
	await expect(right.locator(".cm-content")).not.toContainText(" dock");
	await right.locator(".page-heading").hover();
	await right
		.locator(".page-heading")
		.getByRole("button", { name: "Hold Coastal walks" })
		.click();
	await button("Conversations").click();
	await expect(w.locator(".held .cm-content")).toBeVisible();
	await w.locator(".held .cm-content").press("Control+End");
	await w.keyboard.insertText(" pier");
	await w.locator("#page-1").click();
	await expect(w.locator(".cm-content")).toHaveCount(1);
	await expect(d.body()).toContainText(" pier");
	await expect(w.locator("footer output")).toHaveText("Saved");
	await d.close();
	const next = await d.launch();
	await expect(next.locator(".held .cm-content")).toContainText(" pier");
	await d.close();
});

for (const volume of ["few", "many"])
	test(`Go to anything across spaces with ${volume} records`, async (t) => {
		const { d, win, button } = await seeDesktop(t, volume);
		await button("New space").click();
		const edit = win.getByRole("dialog");
		await edit.getByLabel("Name of the space").fill("Walking routes");
		await edit
			.getByRole("checkbox", { name: "Coastal walks", exact: true })
			.check();
		await edit.getByRole("button", { name: "Done" }).click();
		await win.locator("#page-1").click();
		const dialog = win.locator(".finder");
		const query = dialog.getByRole("textbox");
		await button("Go to anything (+)").click();
		await expect(dialog.locator(".hit-title")).toHaveText([
			"All of this computer",
			"Walking routes",
		]);
		await expect(dialog.locator(".hit-path")).toHaveCount(0);
		await query.fill("Coastal walks");
		await expect(dialog.locator(".hit-path")).toHaveCount(0);
		await query.fill("Distances");
		await expect(dialog.locator(".hit-path")).toHaveText(["Coastal walks"]);
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await query.fill("");
			await d.shot(`${volume}-spaces-${width}`);
			await query.fill("walk");
			await expect(dialog.locator("strong")).toHaveText([
				"Spaces",
				"Conversations",
				"Nodes",
			]);
			await d.shot(`${volume}-jump-${width}`);
		}
		await query.fill("#11");
		await expect(dialog.locator(".highlight small")).toHaveText("#11");
		await query.press("Enter");
		await expect(win.locator(".document .read-log").last()).toContainText(
			"25 miles",
		);
		await expect(button("Walking routes")).toHaveAttribute(
			"aria-current",
			"true",
		);
		await button("Back").click();
		await expect(d.title()).toHaveValue("Coastal walks");
		await d.close();
	});
