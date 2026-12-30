import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	assignmentTurn,
	confirmDelete,
	desktop,
	fixtureDatabase,
	fixtureRequest,
	fixtures,
	secondWindow,
	seedChat,
	seedTree,
	sharedDaemon,
	sharedEditor,
} from "./fixture-pages.mjs";

test("two windows share a node and restore independent places", async (t) => {
	const d = desktop(t);
	let a = await d.launch();
	await d.create();
	await d.title().fill("Northlight");
	await d.body().fill("First");
	await d.create();
	await d.title().fill("Seas");
	await d.saved();
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	const tab = (w, name) => w.getByRole("tab", { name, exact: true });
	const body = (w) => w.locator(".cm-content").first();
	const take = (w) => w.getByRole("button", { name: "Edit here" });
	await tab(b, "Seas").click();
	await expect(take(b)).toBeVisible();
	await d.body().fill("Tide");
	await expect(body(b)).toHaveText("Tide");
	await take(b).click();
	await expect(take(a)).toBeVisible();
	await body(b).press("Control+End");
	await b.keyboard.type(" tables");
	await expect(body(a)).toHaveText("Tide tables");
	await tab(a, "Northlight").click();
	await d.body().fill("On the coast");
	await d.saved();
	await d.shot("first");
	await d.windowShot(b, "second");
	await d.close();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(body(a)).toHaveText("On the coast");
	await expect(body(b)).toHaveText("Tide tables");
	await a.keyboard.press("Alt+ArrowLeft");
	await expect(take(a)).toBeVisible();
	await d.close();
});

test("two windows keep one live chat and one draft through takeover", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const a = await d.launch();
	const click = (w, name) =>
		w.getByRole("button", { name, exact: true }).click();
	await d.create();
	await d.title().fill("Voyage");
	await seedChat(a, "codex");
	await expect(a.locator(".session-open")).toBeVisible();
	const [thread] = daemon.threads.values();
	thread.status = { type: "active", activeFlags: [] };
	thread.turns = [
		{
			...assignmentTurn(crypto.randomUUID(), "Read this"),
			status: "inProgress",
			completedAt: null,
		},
	];
	daemon.stallResume = true;
	const joins = () =>
		daemon.calls.filter((c) => c.method === "thread/resume").length;
	await a.locator(".session-open").click();
	await expect.poll(joins).toBe(1);
	const draft = (w) => w.locator(".composer textarea");
	await draft(a).fill("First");
	await click(a, "Rig windows");
	const menu = a.locator(".window-menu");
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("button")).toHaveCount(1);
	expect((await menu.boundingBox()).width).toBeLessThan(300);
	expect(
		await menu.evaluate(
			(m) => getComputedStyle(m, "::backdrop").backgroundColor,
		),
	).toBe("rgba(0, 0, 0, 0)");
	await d.shot("window-menu");
	await a.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	await click(a, "Rig windows");
	await a.mouse.click(350, 150);
	await expect(menu).toBeHidden();
	await click(a, "Rig windows");
	await a.getByRole("button", { name: /New window/ }).click();
	const b = await secondWindow(d);
	await b.getByRole("tab", { name: "Voyage" }).click();
	await b.locator(".session-open").click();
	await expect(draft(b)).toHaveValue("First");
	await expect(draft(b)).not.toBeEditable();
	await b.locator(".composer .edit-here").click();
	await expect(draft(a)).not.toBeEditable();
	await draft(b).fill("Last words");
	await expect(draft(a)).toHaveValue("Last words");
	await d.windowShot(b, "chat");
	await click(a, "Journal");
	await expect(draft(a)).toHaveValue("Last words");
	assert.equal(joins(), 1);
	assert.ok(!daemon.left);
	await click(b, "Journal");
	await expect(draft(b)).toHaveValue("Last words");
	for (const win of [a, b]) {
		await click(win, "Close journal");
		await click(win, "Close conversation");
		if (win === a) assert.ok(!daemon.left);
	}
	await expect.poll(() => daemon.left).toBe(true);
	await d.close();
	const db = fixtureDatabase(d.database);
	try {
		assert.equal(db.prepare("SELECT text FROM draft").get().text, "Last words");
	} finally {
		db.close();
	}
});

test("two windows share spaces, names and closing tabs, then return to one", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "Island", "Cliffs", null]]);
	let a = await d.launch();
	const click = (w, name) =>
		w.getByRole("button", { name, exact: true }).click();
	await click(a, "New space");
	await a.getByLabel("Name of the space").fill("Coast");
	await a.getByRole("checkbox", { name: "Island", exact: true }).check();
	await click(a, "Done");
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	await expect(b.locator(".frame-brand")).toContainText("All of this computer");
	await click(b, "Coast");
	await b.getByRole("tab", { name: "Island" }).dblclick();
	await b.getByLabel("Tab name", { exact: true }).fill("Trip");
	await b.keyboard.press("Enter");
	await expect(a.getByRole("tab", { name: "Trip" })).toBeVisible();
	await b.getByRole("tab", { name: "Trip" }).click();
	await a.keyboard.press("Alt+w");
	await expect(b.getByRole("tab", { name: "Trip" })).toHaveCount(0);
	await expect(b.locator(".desk[aria-label=Conversations]")).toHaveAttribute(
		"aria-current",
		"true",
	);
	await click(b, "All of this computer");
	await b.keyboard.press("Control+Shift+n");
	await d.close();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(a.locator(".frame-brand")).toContainText("Coast");
	await expect(b.locator(".frame-brand")).toContainText("All of this computer");
	await click(a, "Rig windows");
	await click(a, "Use one window");
	await expect.poll(() => d.windows().length).toBe(1);
	await d.close();
	a = await d.launch();
	await expect(a.locator("[data-pages-loaded=true]")).toBeVisible();
	assert.equal(d.windows().length, 1);
	await d.close();
});

test("two windows veto a failed child save, then survive a crash and launcher drain", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Route", "Clear", null],
	]);
	let a = await d.launch();
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	await b.locator("#page-1").click();
	await b.getByRole("button", { name: "Edit here" }).click();
	const title = (w) => w.getByRole("textbox", { name: "Node title" });
	await (await d.native(b)).evaluate((w) => w.setSize(830, 620));
	await expect.poll(() => b.evaluate(() => innerWidth)).toBe(830);
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await title(b).fill("Keep this");
	await b.getByRole("button", { name: "Close window", exact: true }).click();
	await expect(a.getByRole("alert")).toContainText("save");
	await expect(title(b)).toHaveValue("Keep this");
	db.exec("DROP TRIGGER reject_save");
	await title(b).fill("Restored");
	await d.retry();
	await d.saved();
	await d.close();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(title(a)).toHaveValue("Restored");
	await expect(title(b)).toHaveValue("Restored");
	await expect.poll(() => b.evaluate(() => innerWidth)).toBe(830);
	await expect.poll(() => a.evaluate(() => innerWidth)).toBe(1120);
	await b.getByRole("button", { name: "Edit here" }).click();
	await title(b).fill("Before crash");
	await d.saved();
	await d.crash();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(title(b)).toHaveValue("Before crash");
	const { instance } = d.probe();
	await d.close(() => assert.equal(d.probe(instance).status, "drained"));
});

test("two windows prune deleted history in a space left behind", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Island", "", null],
		[2, "b", "Bay", "", null],
	]);
	let a = await d.launch();
	const click = (w, name) =>
		w.getByRole("button", { name, exact: true }).click();
	await click(a, "New space");
	await a.getByLabel("Name of the space").fill("Coast");
	for (const name of ["Island", "Bay"])
		await a.getByRole("checkbox", { name, exact: true }).check();
	await click(a, "Done");
	await expect(a.locator(".frame-brand")).toContainText("Coast");
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	await click(b, "Coast");
	for (const w of [a, b]) {
		await w.locator("#page-1").click();
		await w.locator("#page-2").click();
		await click(w, "All of this computer");
	}
	await d.close();
	const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
	execFileSync(
		resolve("target/debug/rig"),
		[
			"node",
			"delete",
			"1",
			"--tree-version",
			String(tree.treeVersion),
			"--profile",
			d.profile,
		],
		{ env: { HOME: d.home } },
	);
	a = await d.launch();
	b = await secondWindow(d);
	for (const w of [a, b]) {
		await click(w, "Coast");
		await w.keyboard.press("Alt+ArrowLeft");
		await expect(w.locator(".desk[aria-label=Conversations]")).toHaveAttribute(
			"aria-current",
			"true",
			{ timeout: 900 },
		);
	}
	await d.close();
});

test("two windows keep separate Codex launch previews", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const a = await d.launch();
	await d.create();
	await d.title().fill("Island");
	await d.create();
	await d.title().fill("Bay");
	await d.saved();
	await a.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.locator("#page-1").click();
	const button = (w, name) => w.getByRole("button", { name, exact: true });
	for (const w of [a, b]) {
		await button(w, "All conversations").click();
		await button(w, "+ New").click();
		await button(w, "New Codex").click();
		await expect(button(w, "Start Codex")).toBeEnabled();
	}
	for (const w of [a, b]) {
		await button(w, "Start Codex").click();
		await expect(w.locator(".session-open").last()).toBeVisible({
			timeout: 2000,
		});
		await expect(w.locator(".conversation-notice")).toHaveCount(0);
	}
	assert.equal(daemon.threads.size, 2);
	await d.close();
});

test("two windows let the reader scroll and copy without editing", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Coast", "Watch the tide\n".repeat(120), null],
	]);
	const a = await d.launch();
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.locator("#page-1").click();
	const top = (w) => w.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await b.locator(".cm-scroller").hover({ timeout: 1000 });
	await b.mouse.wheel(0, 420);
	await expect.poll(() => top(b), { timeout: 1000 }).toBeGreaterThan(0);
	assert.equal(await top(a), 0);
	await b.locator(".cm-line").filter({ hasText: "Watch" }).nth(25).dblclick();
	await expect
		.poll(() => b.evaluate(() => getSelection().toString().length))
		.toBeGreaterThan(0);
	await b.keyboard.type("lost");
	await expect(b.locator(".cm-content")).not.toContainText("lost");
	await d.close();
});

test("two windows returning to one during a close veto leaves no blank child", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [[1, "a", "Tide", "", null]]);
	const a = await d.launch();
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	await secondWindow(d);
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await d.title().fill("Keep");
	await a.getByRole("button", { name: "Rig windows" }).click();
	await (await d.native(a)).evaluate((w) => {
		const contents = w.webContents;
		const send = contents.send.bind(contents);
		contents.send = (channel, ...args) => {
			if (channel !== "close") return send(channel, ...args);
			contents.send = send;
			void contents
				.executeJavaScript(
					'document.querySelector(".window-menu button:nth-child(2)").click()',
				)
				.then(() => send(channel, ...args));
		};
		w.close();
	});
	await expect(a.getByRole("alert")).toContainText("save");
	await expect.poll(() => d.windows().length, { timeout: 1200 }).toBe(1);
	db.exec("DROP TRIGGER reject_save");
	await d.retry();
	await d.saved();
	await d.close();
});

for (const size of [3, 97])
	test(`All searches stored replies and former nodes with ${size} conversations`, async (t) => {
		const d = sharedEditor(t);
		const db = seedTree(t, d.profile, d.database, [
			[1, "a", "New kitchen", "", null],
			[2, "b", "Lighting", "", null],
			[3, "c", "Old garden", "", null, 3, 1],
		]);
		const examples = [
			[
				"Island dimensions",
				"The island leaves a clear path to the garden door.",
			],
			["Cabinet fronts", "The carpenter can deliver the oak fronts on Friday."],
			[
				"Pendant lights",
				"Two warm lights go above the counter. The electrician has the sketches.",
			],
			["Garden gate", "The gate opens away from the street."],
			["Wall colour", "The lighter blue matches the floor tiles."],
			["New extractor", "We need a quieter fan for the open kitchen."],
			["Floor samples", "The stone sample is ready for collection."],
			["Final estimate", "The quote includes fitting and delivery."],
		];
		const now = Math.floor(Date.now() / 1000);
		for (let i = 0; i < size; i++) {
			const id = crypto.randomUUID();
			const [name, text] = examples[i % examples.length];
			db.prepare(
				"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
			).run(id, crypto.randomUUID());
			db.prepare("INSERT INTO links(rig,node) VALUES(?,?)").run(
				id,
				i === 1 ? 3 : (i % 2) + 1,
			);
			db.prepare("INSERT INTO conversation_names VALUES(?,?)").run(
				id,
				i < 8 ? name : `${name} · ${1 + Math.floor(i / 8)}`,
			);
			const at =
				i === 2 ? now : i === 1 ? now - 55 * 86400 : now - 3600 - i * 86400;
			const turn = crypto.randomUUID().replace(/^(.{14})./, "$17");
			db.prepare(
				"INSERT INTO see(rig,turn,phase,line,baseline) VALUES(?,?,?,?,?)",
			).run(
				id,
				turn,
				JSON.stringify({ Completed: at }),
				JSON.stringify({ kind: "reply", text }),
				turn,
			);
		}
		const w = await d.launch();
		const click = (name) =>
			w.getByRole("button", { name, exact: true }).click();
		await click("All conversations");
		const rows = w.locator(".directory .session-open");
		await expect(rows).toHaveCount(size);
		await expect(rows.first()).toContainText("Pendant lights");
		const find = w.getByRole("searchbox", { name: "Find a conversation" });
		for (const width of [1320, 900, 560]) {
			await d.resize(width, width === 560 ? 550 : 780);
			await expect(rows.first()).toBeInViewport();
			await d.shot(`all-${size}-${width}`);
			assert.equal(
				await w
					.locator(".directory")
					.evaluate((el) => el.scrollWidth <= el.clientWidth),
				true,
			);
		}
		await d.resize(1120, 760);
		await find.fill("old garden carpenter");
		await expect(rows).toHaveCount(1);
		await expect(rows.locator("mark")).toHaveText([
			"Old",
			"garden",
			"carpenter",
		]);
		await rows.click({ button: "right" });
		await expect(
			w.getByRole("button", { name: "Check", exact: true }),
		).toBeVisible();
		await expect(
			w.getByRole("button", { name: "Open in Herdr ↗" }),
		).toBeVisible();
		await w.keyboard.press("Escape");
		await find.fill("pndnt #3");
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText("Pendant lights");
		await rows.click();
		await click("Close conversation");
		await expect(find).toHaveValue("pndnt #3");
		await find.fill("");
		await w.getByText("Any date", { exact: true }).click();
		await d.shot("any-date");
		await w.getByLabel("Through").fill("2000-01-01");
		await expect(
			w.getByRole("button", { name: "Through 2000-01-01" }),
		).toBeVisible();
		await expect(rows).toHaveCount(0);
		await click("Clear dates");
		await w.keyboard.press("Escape");
		await click("+ New");
		await expect(
			w.getByRole("button", { name: "New Codex", exact: true }),
		).toBeInViewport();
		await d.shot("new-menu");
		await w.keyboard.press("Escape");
		await click("New space");
		await w.getByLabel("Name of the space").fill("Lights");
		await w.getByRole("checkbox", { name: "New kitchen", exact: true }).check();
		await click("Done");
		await click("All conversations");
		await expect(rows.first()).toContainText("New kitchen");
		await find.fill("old garden carpenter");
		await expect(rows).toHaveCount(0);
		await click("Search everywhere");
		await expect(rows.filter({ hasText: "Old garden" })).toHaveCount(1);
		await click("Search in Lights");
		await expect(rows).toHaveCount(0);
		await d.close();
	});

test("All distinguishes matching names by parent through deletion", async (t) => {
	const d = sharedEditor(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Kitchen", "", null],
		[2, "b", "Garage", "", null],
		[3, "c", "Lighting", "", 1],
		[4, "d", "Lighting", "", 2],
	]);
	for (const i of [1, 2]) {
		const id = crypto.randomUUID();
		db.prepare(
			"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
		).run(id, crypto.randomUUID());
		db.prepare("INSERT INTO links(rig,node) VALUES(?,?)").run(id, i + 2);
		db.prepare("INSERT INTO conversation_names VALUES(?,'Estimate')").run(id);
		const turn = crypto.randomUUID().replace(/^(.{14})./, "$17");
		const at = new Date(2026, 9, i, 0, 0, 1).getTime() / 1000;
		db.prepare("INSERT INTO see(rig,turn,phase,baseline) VALUES(?,?,?,?)").run(
			id,
			turn,
			JSON.stringify({ Completed: at }),
			turn,
		);
	}
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	const rows = w.locator(".directory .session-open");
	await click("All conversations");
	await expect(rows).toHaveText([/Garage › Lighting/, /Kitchen › Lighting/]);
	await w.getByText("Any date", { exact: true }).click();
	await w.getByLabel("From", { exact: true }).fill("2026-10-02");
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText("#2");
	for (const field of ["From", "Through"])
		await w.getByLabel(field, { exact: true }).fill("2026-10-01");
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText("#1");
	const find = w.getByRole("searchbox", { name: "Find a conversation" });
	await find.fill("kitchen");
	await expect(rows.locator("mark")).toHaveText("Kitchen");
	await rows.click();
	await expect(w.locator(".chat-bar")).toContainText("#1");
	await click("Close conversation");
	await w.locator("#page-1").press("Delete");
	await confirmDelete(w);
	await click("All conversations");
	await find.fill("kitchen");
	await expect(rows).toContainText("Kitchen › Lighting · Put away");
	await rows.click();
	await expect(w.locator(".chat-bar")).toContainText("#1");
	await d.close();
});

test("Journal interleaves saved facts and notes, jumps across pages and reports a missing turn", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const w = await d.launch();
	const button = (name) => w.getByRole("button", { name, exact: true });
	await d.create();
	await d.title().fill("First island");
	await d.create();
	await d.title().fill("Island guide");
	await seedChat(w, "codex");
	await expect(w.locator(".session-open")).toBeVisible();
	const [thread] = daemon.threads.values();
	const turns = Array.from({ length: 26 }, (_, i) => ({
		id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
		status: "completed",
		startedAt: 10 + i * 2,
		completedAt: 11 + i * 2,
		items: [
			{
				type: "agentMessage",
				phase: "final_answer",
				text:
					i === 0
						? "The tide turns at noon."
						: i === 24
							? "A long line on the map.\n\n".repeat(125)
							: `Checkpoint ${i} along the coastal path`,
			},
		],
	}));
	turns[0].items.unshift({
		type: "agentMessage",
		phase: "commentary",
		text: "A side trip to the first island.",
	});
	thread.turns = turns;
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	const { rig } = db.prepare("SELECT rig FROM conversations").get();
	const prior = new Date();
	prior.setDate(prior.getDate() - 2);
	const at = prior.setHours(12, 0, 0, 0) / 1000;
	db.prepare(
		"INSERT INTO links(rig,node,initial,opened,first_turn,ended,last_turn,last_item) VALUES(?,1,0,?,?,?,?,'0')",
	).run(rig, at * 1000, turns[0].id, at * 1000 + 1, turns[0].id);
	db.prepare("INSERT INTO journal VALUES(?,?,0,1,?,?,?, ?,?)").run(
		rig,
		thread.id,
		turns[0].id,
		turns[0].id,
		"fixture",
		(at + 2) * 1000,
		"Take the inland road after lunch.",
	);
	db.prepare(
		"INSERT INTO team_stop(subject,turn,reason,at,words) VALUES(1,?,'Finished',?,?)",
	).run(turns[0].id, at, turns[0].items[1].text);
	const add = (time, ...events) =>
		db
			.prepare(
				"INSERT INTO see_history(rig,at,actor,cause,events) VALUES(?,?,'Rig','Observed',?)",
			)
			.run(rig, at + time, JSON.stringify(events));
	add(1, { event: "Cut", turn: turns[1].id });
	add(
		3,
		{ event: "Resumed", turn: turns[2].id },
		{ event: "Interrupted", turn: turns[2].id },
	);
	add(4, { event: "Done", turn: turns[25].id });
	add(5, { event: "Undone", turn: turns[25].id });
	add(6, { event: "Cut", turn: crypto.randomUUID() });
	await w.locator(".session-open").click();
	await expect(
		w.getByText("Checkpoint 25 along the coastal path"),
	).toBeVisible();
	await button("Journal").click();
	const feed = w.locator(".timeline");
	await expect(feed.locator(".journal-entry p")).toHaveText([
		"Take the inland road after lunch.",
	]);
	await button("Actions").click();
	await expect(feed.locator(".see-event strong")).toHaveText([
		"Finished",
		"Cut off",
		"Resumed",
		"Interrupted by you",
		"Done by you",
		"Undone",
		"Cut off",
	]);
	await expect(feed.locator("h3")).toHaveCount(2);
	await d.shot("journal-facts");
	// Two windows have independent ranges. A jump needs a fresh head, while
	// the other window has already asked for the page before it.
	await w.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.getByRole("tab", { name: "Island guide" }).click();
	await b.locator(".session-open").click();
	await expect(
		b.getByText("Checkpoint 25 along the coastal path"),
	).toBeInViewport();
	daemon.hold = thread.id;
	await b.locator(".read-log").evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect.poll(() => typeof daemon.release).toBe("function");
	await feed.getByText("Done by you").click();
	await expect(w.getByText(/Finding this turn/)).toBeVisible();
	daemon.hold = null;
	daemon.release();
	await expect(w.locator(".read-entry:focus")).toContainText("Checkpoint 25");
	await expect(b.getByText("Checkpoint 13 along the coastal path")).toHaveCount(
		1,
	);
	if (!(await feed.isVisible())) await button("Journal").click();
	await button("Actions").click();
	await feed.getByText("The tide turns at noon.").click();
	await expect(w.getByText("The tide turns at noon.")).toBeInViewport();
	await expect(w.locator(".read-entry:focus")).toContainText(
		"The tide turns at noon.",
	);
	if (!(await feed.isVisible())) await button("Journal").click();
	await button("Actions").click();
	await feed.getByText("Cut off").last().click();
	await expect(w.getByText(/This turn is unavailable/)).toBeVisible();
	await w.getByRole("tab", { name: "First island" }).click();
	if (await w.locator(".older button").count())
		await w.locator(".older button").click();
	await w.locator(".here .session-open").click();
	await expect(w.locator("button.work-event:focus")).toContainText(
		"First island",
	);
	await w.locator("button.work-event:focus").click();
	await expect(w.locator(".read-entry:focus")).toContainText(
		"A side trip to the first island.",
	);
	assert.equal(
		daemon.calls.some((c) =>
			["turn/start", "thread/resume"].includes(c.method),
		),
		false,
	);
	await d.close();
});
