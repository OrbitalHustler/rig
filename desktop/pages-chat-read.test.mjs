import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve, status } from "./fixture-core.mjs";
import {
	account,
	confirmDelete,
	desktop,
	fixtureDatabase,
	fixtureRequest,
	seedChat,
	seedTree,
	sharedEditor,
	waitingForLock,
	writeOnNode,
} from "./fixture-pages.mjs";
import {
	associations,
	candidate,
	pendingTitle,
	priorityRows,
	sidebarRows,
	spaceRows,
} from "./sidebar/associations.js";

test("provider commands never inherit the App profile", (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-providers-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const bin = join(home, ".local/bin");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(home, ".codex"));
	const database = join(home, "pages.sqlite");
	const run = (op) =>
		execFileSync(resolve("target/debug/rig-core"), ["bridge", database], {
			env: { HOME: home, RIG_PROFILE_DIR: join(home, "other") },
			input: JSON.stringify({ id: 1, ...op }),
			timeout: 8000,
		});
	fixtureRequest(home, database, { op: "create" });
	for (const [provider, name] of [
		["claude", "ccam"],
		["codex", "codex"],
	]) {
		writeFileSync(
			join(bin, name),
			'#!/bin/bash\nif [[ -v RIG_PROFILE_DIR ]]; then echo present; fi > "$HOME/probe"\nexit 1\n',
			{ mode: 0o700 },
		);
		const reply = run({
			op: "conversation",
			page: 1,
			request: { action: "preview", provider },
		});
		const probe = join(home, "probe");
		if (provider === "claude") {
			assert.equal(readFileSync(probe, "utf8"), "");
			rmSync(probe);
		} else {
			// No user bus here. The lifetime probe checks the service environment.
			assert.match(JSON.parse(reply).value.message, /systemd user manager/);
			assert.equal(existsSync(probe), false);
		}
	}
});

test("Rig sidebar selects an existing desktop profile without writes", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-sidebar-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const run = (env = {}, ok = false) => {
		const result = spawnSync(resolve("target/debug/rig-core"), ["--sidebar"], {
			cwd: home,
			env: { HOME: home, ...env },
			encoding: "utf8",
			timeout: 5000,
		});
		assert.equal(result.status, ok ? 0 : 1, result.stderr);
		assert.equal(result.stderr, "");
		const reply = JSON.parse(result.stdout);
		if (ok) assert.deepEqual(reply, { rows: [] });
		else {
			assert.ok(reply.error);
			assert.equal(reply.outcome, "notDispatched");
		}
	};
	run();
	assert.deepEqual(readdirSync(home), []);
	const profile = join(home, ".local/share/rig");
	const db = join(profile, "pages.sqlite");
	mkdirSync(profile, { recursive: true });
	run();
	assert.deepEqual(readdirSync(profile), []);
	await serve(profile, { HOME: home }).stop();
	const snapshot = readFileSync(db);
	run({}, true);
	run({ RIG_PROFILE_DIR: join(home, "missing") });
	run({ RIG_PROFILE_DIR: "relative" });
	run({ RIG_PROFILE: "legacy" });
	assert.ok(!existsSync(join(home, "missing")));
	const data = join(home, "other data");
	mkdirSync(data);
	symlinkSync(profile, join(data, "rig"));
	run({ XDG_DATA_HOME: data });
	run({ XDG_DATA_HOME: home, RIG_PROFILE_DIR: profile }, true);
	// Electron and Linux can resolve this alias to different existing directories.
	mkdirSync(join(home, "nested/sub"), { recursive: true });
	symlinkSync(join(home, "nested/sub"), join(home, "link"));
	symlinkSync(profile, join(home, "nested/profile"));
	copyFileSync(db, join(data, "pages.sqlite"));
	symlinkSync(data, join(home, "profile"));
	symlinkSync("link/../profile", join(home, "rig"));
	run({ XDG_DATA_HOME: home });
	run({ RIG_PROFILE_DIR: join(home, "rig") });
	assert.deepEqual(readFileSync(db), snapshot);
	for (const sql of ["PRAGMA user_version=5", "PRAGMA journal_mode=WAL"]) {
		writeFileSync(db, snapshot);
		const connection = fixtureDatabase(db);
		connection.exec(sql);
		connection.close();
		const before = readFileSync(db);
		run();
		assert.deepEqual(readFileSync(db), before);
		assert.deepEqual(readdirSync(profile).sort(), [".control", "pages.sqlite"]);
	}
});

test("Rig sidebar requires the current local attachment, including its selector", () => {
	const source = {
		binary: "/fixture/rig-core",
		database: "/fixture/pages.sqlite",
	};
	const nonce = crypto.randomUUID();
	const key = crypto.randomUUID();
	const row = {
		key,
		nonce,
		launch: [source.binary, "--attach", source.database, key, nonce],
		page: "Rendering",
		number: 22,
		created: 2,
		terminal: "t7",
		pid: 444,
		foreground: ["claude", "attach", "abcd1234"],
	};
	const t = {
		address: "t7",
		state: "live",
		created_ms: 2,
		foreground: { pid: 444, argv: row.foreground },
		argv: [source.binary, "--attach", source.database, key, row.nonce],
	};
	const a = {
		address: "t7",
		app: "claude-code",
		pane: "p",
		space: "s",
		tab: "b",
		title: `rig-${key}`,
	};
	const tab = { id: "b", named: false };
	const space = { id: "s", machine: null, tabs: [tab] };
	const pane = { pane: "p", terminal: "t7", tab: "b" };
	const match = (r = row, terminal = t, agent = a, s = space, p = pane) =>
		associations(
			source,
			sidebarRows(JSON.stringify({ rows: [r] })),
			[terminal],
			[agent],
			[s],
			[p],
		);
	const clipped = `${key.slice(0, 29)}...`;
	const codex = { ...row, codex: { shell: 888, titles: [key, clipped] } };
	const terminal = { ...t, pid: 888, title: clipped, foreground: undefined };
	const agent = { ...a, app: "codex", title: clipped };
	const installed = { binary: "/home/user/.local/bin/rig" };
	const display = (argv, rows = [codex]) =>
		associations(
			installed,
			sidebarRows(JSON.stringify({ rows })),
			[{ ...terminal, argv }],
			[agent],
			[space],
			[pane],
		);
	assert.equal(display(["shell", ...t.argv]).byAddress.size, 1);
	const retained = { ...codex, database: source.database, pageId: "1" };
	const fresh = { ...retained, launch: t.argv.with(0, "/current/rig-core") };
	const group = (r) => display(r.launch, [r]).byAddress.get("t7").group;
	assert.equal(group(retained), group(fresh));
	assert.notEqual(group(retained), group({ ...retained, pageId: "2" }));
	assert.equal(display(fresh.launch, [retained]).byAddress.size, 0);
	for (const index of t.argv.keys()) {
		const changed = t.argv.with(index, "/untrusted");
		assert.equal(display(changed).byAddress.size, 0);
		assert.equal(display(changed).candidates.size, 0);
	}
	for (const [index, value] of [
		"/other/rig-core",
		"--restore-codex",
		"/other/pages.sqlite",
		crypto.randomUUID(),
		crypto.randomUUID(),
	].entries()) {
		assert.equal(display(t.argv.with(index, value)).byAddress.size, 0);
	}
	assert.ok(candidate(terminal, installed));
	assert.equal(display(t.argv, []).candidates.size, 0);
	assert.equal(display(t.argv).candidates.has("t7"), true);
	const lookalike = [
		"other",
		"/other/rig-core",
		"--attach",
		"/other/pages.sqlite",
		crypto.randomUUID(),
		crypto.randomUUID(),
	];
	assert.ok(candidate({ ...terminal, argv: lookalike }, installed));
	assert.equal(display(lookalike, []).candidates.size, 0);
	assert.equal(display(lookalike).candidates.size, 0);
	assert.equal(
		associations(source, [], [t], [a], [space], [pane]).candidates.has("t7"),
		true,
	);
	assert.equal(display(t.argv).byAddress.size, 1);
	assert.equal(
		match(codex, terminal, agent).byAddress.get("t7").secondary,
		"Codex #22 · Rendering",
	);
	assert.equal(pendingTitle(clipped, "codex"), "Codex");
	for (const changed of [{ title: "another" }, { pid: 111 }, { created_ms: 3 }])
		assert.equal(
			match(codex, { ...terminal, ...changed }, agent).byAddress.size,
			0,
		);
	const current = match();
	assert.equal(current.byAddress.get("t7").secondary, "Claude #22 · Rendering");
	assert.equal(pendingTitle(a.title), "Claude");
	assert.ok(!JSON.stringify(current.bySpace.get("s")).includes(key));
	assert.equal(
		match(row, t, { ...a, pane_name: "Baking" }).byAddress.get("t7").primary,
		"Baking",
	);
	const named = (pageId, page = "Rendering", name = "Review lighting") =>
		match({ ...row, pageId, page, name }, t, {
			...a,
			pane_name: "Baking",
		}).byAddress.get("t7");
	assert.equal(named("1").primary, "Review lighting");
	assert.equal(
		named("1", "Rendering", "rig-deadbeef regression").primary,
		"rig-deadbeef regression",
	);
	assert.equal(named("1", "Rendering", `rig-${key}`).primary, "Baking");
	assert.equal(named("1").group, named("1", "Renamed").group);
	assert.notEqual(named("1").group, named("2").group);
	assert.equal(named(undefined).group, null);
	assert.equal(named("bad").group, null);
	for (const view of [
		match({ ...row, nonce: "old" }),
		match({ ...row, key: "wrong" }),
		match({ ...row, created: 1 }),
		match({ ...row, pid: 33 }),
		match({ ...row, foreground: ["claude", "attach", "abcd2345"] }),
		match(row, { ...t, foreground: { pid: 444, argv: ["claude", "agents"] } }),
		match(row, {
			...t,
			argv: [source.binary, "--attach", "/another", key, row.nonce],
		}),
		match(row, t, { ...a, app: "codex" }),
		match(row, t, a, { ...space, machine: "remote" }),
		match(row, t, a, space, { ...pane, tab: "moved" }),
		associations(source, [], [t], [a], [space], [pane]),
	]) {
		assert.equal(view.byAddress.size, 0);
		assert.equal(view.bySpace.size, 0);
	}
	const mixed = associations(
		source,
		[row],
		[t],
		[a, { ...a, address: "t8", app: "codex", pane: "q" }],
		[space],
		[pane, { ...pane, pane: "q", terminal: "t8" }],
	);
	assert.deepEqual([...mixed.byAddress.keys()], ["t7"]);
	assert.equal(mixed.bySpace.get("s").page, "Rendering");
	const two = associations(
		source,
		[
			row,
			{
				...row,
				terminal: "t9",
				key: "second",
				nonce: "next",
				launch: [...t.argv.slice(0, -2), "second", "next"],
				pid: 445,
				number: 23,
			},
		],
		[
			t,
			{
				...t,
				address: "t9",
				argv: [...t.argv.slice(0, -2), "second", "next"],
				foreground: { ...t.foreground, pid: 445 },
			},
		],
		[a, { ...a, address: "t9", pane: "q" }],
		[space],
		[pane, { ...pane, pane: "q", terminal: "t9" }],
	);
	assert.equal(two.byAddress.size, 2);
	assert.equal(two.bySpace.get("s"), null);
});

test("Rig Spaces preserve intervening rows and checkout families when folded", () => {
	const rows = [1, 2, 3, 4, 5, 6].map((id) => ({
		w: { id, active: id === 4 },
		tree: id === 6,
	}));
	const links = new Map([1, 2, 4, 5, 6].map((id) => [id, { group: "page" }]));
	const expanded = spaceRows(rows, links, new Set());
	assert.deepEqual(
		expanded.filter((r) => r.w),
		rows,
	);
	assert.deepEqual(
		expanded.filter((r) => r.members).map((r) => r.members.length),
		[2, 1],
	);
	const folded = spaceRows(rows, links, new Set(["page"]));
	assert.deepEqual(
		folded.map((r) => r.w?.id ?? "header"),
		["header", 3, "header", 5, 6],
	);
	assert.equal(
		folded.findIndex((r) => r.active),
		2,
	);
});

test("Priority keeps the most urgent effective member first and a folded page in place", () => {
	const links = new Map([
		["a", { group: "one" }],
		["b", { group: "one" }],
		["c", { group: "two" }],
	]);
	const item = (address, state) => ({
		agent: { address, status: "working" },
		state,
	});
	const a = item("a", "working"),
		b = item("b", "blocked"),
		c = item("c", "working"),
		ordinary = item("other", "done");
	const group = (rows, folded = new Set()) => priorityRows(rows, links, folded);
	const urgent = group([b, ordinary, c, a]);
	assert.deepEqual(
		urgent.map((r) => r.agent.address),
		["b", "other", "c"],
	);
	assert.deepEqual(urgent[0].visible, [b, a]);
	const folds = new Set([urgent[0].key]);
	const collapsed = group([b, ordinary, c, a], folds);
	assert.equal(collapsed[0].state, "blocked");
	assert.equal(collapsed[0].members.length, 2);
	assert.deepEqual(
		collapsed.flatMap((r) => r.visible ?? [r]),
		[ordinary, c],
	);
	const resolved = group([ordinary, c, a], folds);
	assert.equal(resolved[2].state, "working");
	assert.deepEqual(resolved[2].visible, []);
	const idle = item("a", "idle");
	assert.deepEqual(group([ordinary, idle], folds), [ordinary, idle]);
	idle.agent.pinned = true;
	assert.deepEqual(group([idle], folds)[0].visible, [idle]);
});

test("external children refresh in order without disturbing the editor or preview", async (t) => {
	const { home, database, profile, launch, rows, body, close, shot } =
		desktop(t);
	const { flag } = account(home);
	seedTree(t, profile, database, [
		[1, "a", "Root", `${"Paragraph\r\n".repeat(120)}End`, null],
	]);
	const win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	const add = (title, parent = 1) => {
		const { page } = fixtureRequest(home, database, {
			op: "create",
			token: title,
			parent,
		});
		fixtureRequest(home, database, {
			op: "save",
			page: { ...page, title, body: `${title} note` },
		});
	};
	await rows().first().click();
	await body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	const offset = () =>
		win.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await expect.poll(offset).toBeGreaterThan(1000);
	await win.evaluate(() => new Promise(requestAnimationFrame));
	const bottom = await offset();
	add("Zulu");
	add("Alpha");
	await expect(rows()).toHaveText(["Root", "Zulu", "Alpha"]);
	await expect(body()).toBeFocused();
	assert.equal(await offset(), bottom);
	assert.equal(await win.evaluate(() => getSelection().toString()), "End");
	await expect(win.getByRole("tab")).toHaveText(["Root"]);
	// CodeMirror normalizes CRLF. Reopening the unchanged note must retain its session.
	await rows().last().click();
	await rows().first().click();
	await expect.poll(offset).toBe(bottom);
	await body().focus();
	await expect
		.poll(() => win.evaluate(() => getSelection().toString()))
		.toBe("End");
	await rows().last().press("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Root", "Alpha", "Zulu"]);
	flag("lost");
	flag("hidden");
	assert.match((await seedChat(win, "claude")).message, /Launch uncertain/);
	await win.locator(".make-conversation").click();
	await win
		.locator(".ready-chat select[aria-label=Model]")
		.selectOption("claude/opus");
	await writeOnNode(win, "Review");
	const approval = win.getByRole("button", { name: "Start another" });
	await approval.focus();
	add("Third");
	await expect(rows()).toHaveText(["Root", "Alpha", "Zulu", "Third"]);
	await expect(approval).toHaveText("Start another");
	await expect(approval).toBeFocused();
	await shot("external-children");
	await win.locator(".ready-chat textarea").fill("");
	await click("Collapse Root");
	add("Fourth");
	add("Other", null);
	await expect(rows()).toHaveText(["Root", "Other"]);
	await click("Expand Root");
	await expect(rows()).toHaveText([
		"Root",
		"Alpha",
		"Zulu",
		"Third",
		"Fourth",
		"Other",
	]);
	await rows().nth(4).click();
	await expect(body()).toHaveText("Fourth note");
	await close();
});

test("external saves refresh inactive notes without reviving stale history or replacing failed drafts", async (t) => {
	const {
		home,
		database,
		profile,
		launch,
		rows,
		title,
		body,
		saved,
		retry,
		close,
	} = sharedEditor(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "First", "Before", null],
		[2, "b", "Second", "", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await body().press("Control+End");
	await win.keyboard.insertText(" edit");
	await saved();
	fixtureRequest(home, database, {
		op: "save",
		page: { id: 1, title: "Changed", body: "After" },
	});
	await rows().last().press("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Second", "Changed"]);
	await expect(title()).toHaveValue("Changed");
	await expect(body()).toHaveText("After");
	await rows().first().click();
	await expect(rows()).toHaveText(["Second", "Changed"]);
	await rows().last().click();
	await expect(body()).toHaveText("After");
	await body().press("Control+z");
	await expect(body()).toHaveText("After");
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages WHEN OLD.id=1 BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await title().fill("Unsaved");
	await body().press("Control+End");
	await win.keyboard.insertText(" draft");
	await expect(win.getByRole("alert")).toContainText("save");
	await rows().first().click();
	fixtureRequest(home, database, { op: "create", token: "more", parent: 1 });
	await expect(rows()).toHaveText(["Second", "Unsaved", "Untitled"]);
	await rows().nth(1).click();
	await expect(body()).toHaveText("After draft");
	db.exec("DROP TRIGGER reject_save");
	await retry();
	await saved();
	await close();
	assert.equal(
		db.prepare("SELECT body FROM pages WHERE id=1").get().body,
		"After draft",
	);
});

test("external renames keep Go to anything on a valid page", async (t) => {
	const { home, profile, database, launch, title, close } = sharedEditor(t);
	seedTree(t, profile, database, [
		[1, "a", "Root", "", null],
		[2, "b", "Target A", "", null],
		[3, "c", "Target B", "", null],
		[4, "d", "Target C", "", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	const errors = [];
	win.on("pageerror", (error) => errors.push(error));
	const rename = (id, title) =>
		fixtureRequest(home, database, {
			op: "save",
			page: { id, title, body: "" },
		});
	await expect(
		win.getByRole("button", { name: "Go to anything", exact: true }),
	).toBeEnabled();
	await win.keyboard.press("Control+k");
	const query = win.getByRole("textbox", { name: "Go to a space" });
	const current = win.locator(".matches .highlight small");
	await query.fill("Target");
	await query.press("ArrowDown");
	await expect(current).toHaveText("#3");
	rename(2, "Other");
	await expect(win.locator(".matches button")).toHaveCount(2);
	await expect(current).toHaveText("#3");
	rename(3, "Renamed");
	await expect(current).toHaveText("#4");
	await expect(query).toBeFocused();
	await win.keyboard.press("Enter");
	await expect(title()).toHaveValue("Target C");
	await win.keyboard.press("Control+k");
	await query.fill("Renamed");
	await expect(current).toHaveText("#3");
	rename(3, "Gone");
	await expect(win.getByText("Nothing is called that.")).toBeVisible();
	await win.keyboard.press("Enter");
	await expect(query).toBeFocused();
	assert.deepEqual(errors, []);
	await close();
});

test("batch selection, drag, exact deletion and restart", async (t) => {
	const {
		home,
		profile,
		database,
		launch,
		close,
		shot,
		rows,
		title,
		body,
		retry,
		resize,
	} = desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Journal", `${"Notes\n".repeat(140)}End`, null],
		[3, "b", "Work", "", null],
		[6, "c", "Plan", "", 3],
		[4, "d", "Hidden", "", 6],
		[5, "e", "Other", "", null],
		[2, "f", "Review", "", 5],
		[7, "g", "Target", "", null],
		[8, "h", "First", "", 7],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const row = (id) => win.locator(`#page-${id}`);
	const ctrl = (id) => row(id).click({ modifiers: ["Control"] });
	const selected = (...ids) =>
		expect(win.locator(".page[aria-pressed=true]")).toHaveText(ids);
	const key = (k) => win.keyboard.press(k);
	const heading = () => win.getByRole("dialog").getByRole("heading");
	const children = () =>
		db
			.prepare("SELECT id FROM pages WHERE parent_id=7 ORDER BY position")
			.all()
			.map((r) => r.id);
	await win.getByRole("button", { name: "Collapse Plan" }).click();
	await body().press("Control+End");
	await win.keyboard.insertText(" draft");
	const scroll = () =>
		win.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await expect.poll(scroll).toBeGreaterThan(1000);
	await win.evaluate(() => new Promise(requestAnimationFrame));
	const top = await scroll();
	await ctrl(2);
	await ctrl(2);
	await key("Delete");
	await expect(win.getByRole("dialog")).toHaveCount(0);
	await ctrl(2);
	await row(3).click({ modifiers: ["Shift"] });
	await selected("Work", "Plan", "Other", "Review");
	await ctrl(5);
	await selected("Work", "Plan", "Review");
	await expect(title()).toHaveValue("Journal");
	await expect(body()).toContainText("End draft");
	assert.equal(await scroll(), top);
	await key("Delete");
	await expect(heading()).toHaveText("Delete 4 nodes?");
	await key("Escape");
	await ctrl(1);
	await shot("batch");
	await ctrl(1);
	await body().press("Control+End");
	await key("Home");
	await key("Delete");
	await expect(body()).toContainText("nd draft");
	await key("Control+z");
	await expect(body()).toContainText("End draft");
	// Select Review before Work. Both click order and numeric order oppose tree order.
	await ctrl(3);
	await ctrl(3);
	await row(2).dragTo(row(6));
	await expect(win.getByRole("alert")).toHaveCount(0);
	assert.equal(
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id,
		5,
	);
	assert.deepEqual(children(), [8]);
	db.exec(
		"CREATE TRIGGER reject_move BEFORE UPDATE OF parent_id ON pages WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'blocked'); END",
	);
	await row(6).hover();
	await win.mouse.down();
	const box = await row(7).boundingBox();
	await win.mouse.move(box.x + 14, box.y + 14, { steps: 8 });
	await win.mouse.move(box.x + 16, box.y + 14);
	await expect(win.locator("[data-drop=inside]")).toHaveAttribute(
		"data-id",
		"7",
	);
	await shot("batch-drag");
	await win.mouse.up();
	await expect(win.getByRole("alert")).toContainText("move");
	assert.deepEqual(children(), [8]);
	db.exec("DROP TRIGGER reject_move");
	await retry();
	await expect(rows()).toHaveText([
		"Journal",
		"Other",
		"Target",
		"First",
		"Work",
		"Plan",
		"Review",
	]);
	assert.deepEqual(children(), [8, 3, 2]);
	await selected("Work", "Plan", "Review");
	await row(2).click({ button: "right" });
	await win.getByRole("button", { name: /Delete selection/ }).click();
	await expect(heading()).toHaveText("Delete 4 nodes?");
	await resize(620, 460);
	await shot("batch-delete");
	await win.getByRole("button", { name: "Cancel" }).click();
	await selected("Work", "Plan", "Review");
	await key("Delete");
	fixtureRequest(home, database, { op: "create", token: "late", parent: 4 });
	fixtureRequest(home, database, {
		op: "create",
		token: "marker",
		parent: null,
	});
	await expect(row(10)).toBeVisible();
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("Nothing deleted");
	await selected("Work", "Plan", "Review");
	await key("Delete");
	await expect(heading()).toHaveText("Delete 5 nodes?");
	await confirmDelete(win);
	await expect(rows()).toHaveText([
		"Journal",
		"Other",
		"Target",
		"First",
		"Untitled",
	]);
	await expect(title()).toHaveValue("Journal");
	await close();
	win = await launch();
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(row(2)).toBeFocused();
	await selected();
	assert.deepEqual(children(), [8, 3, 2]);
	await win.getByRole("button", { name: "Expand Plan" }).click();
	await expect(rows()).toHaveText([
		"Journal",
		"Other",
		"Target",
		"First",
		"Work",
		"Plan",
		"Hidden",
		"Untitled",
		"Review",
		"Untitled",
	]);
	await row(4).click();
	await ctrl(2);
	await ctrl(3);
	await key("Delete");
	await confirmDelete(win);
	await expect(row(10)).toBeFocused();
	await key("Control+z");
	await expect(row(2)).toBeFocused();
	await close();
});

test("a waiting external child cannot outlive a deleted parent", async (t) => {
	const { home, profile, database } = desktop(t);
	mkdirSync(profile);
	fixtureRequest(home, database, {
		op: "create",
		token: "parent",
		parent: null,
	});
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec("BEGIN IMMEDIATE; UPDATE pages SET deleted=1 WHERE id=1");
	const writer = spawn(
		"target/debug/rig",
		["page", "create", "--parent", "1", "--profile", profile],
		{
			env: { HOME: home, PATH: "/usr/bin" },
		},
	);
	t.after(() => writer.kill());
	const exit = once(writer, "close");
	let response = "";
	writer.stdout.on("data", (chunk) => {
		response += chunk;
	});
	writer.stdin.end("late");
	await waitingForLock(status(profile));
	db.exec("COMMIT");
	assert.deepEqual(await exit, [1, null]);
	assert.equal(JSON.parse(response).outcome, "rejected");
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL").get().n,
		0,
	);
});
