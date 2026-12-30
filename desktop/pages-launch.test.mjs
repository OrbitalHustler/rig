import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	account,
	confirmDelete,
	desktop,
	fixtureDatabase,
	fixtures,
	inspectPendingLaunch,
	reopenTab,
	rowAction,
	seedChat,
	seedTree,
	sharedDaemon,
	stopTrial,
	writeOnNode,
} from "./fixture-pages.mjs";

test("conversation rows keep names, activity and actions distinct at minimum width", async (t) => {
	const { home, database, launch, create, title, resize, shot, close } =
		desktop(t);
	account(home);
	const daemon = await sharedDaemon(t, home);
	const win = await launch();
	await create();
	await title().fill("Authentication");
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	for (let i = 1; i <= 4; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	await seedChat(win, "claude");
	await win.locator(".more-here").click();
	await expect(
		win
			.getByRole("group", { name: "Claude #5", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	const threads = [...daemon.threads.values()];
	threads[0].status.type = "active";
	threads[2].status.type = "notLoaded";
	const name = `Review-${"W".repeat(84)}final`;
	const folder = join(
		home,
		"projects",
		"authentication",
		"token-refresh",
		"integration-tests",
	);
	mkdirSync(folder, { recursive: true });
	threads[2].cwd = folder;
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec(`
		BEGIN IMMEDIATE;
		CREATE TABLE IF NOT EXISTS conversation_names(rig TEXT PRIMARY KEY, name TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS codex_imports(rig TEXT PRIMARY KEY);
		INSERT INTO codex_imports SELECT rig FROM conversations WHERE number=3;
		INSERT INTO conversation_names SELECT rig,'Session tests' FROM conversations WHERE number IN (1,2);
	`);
	db.prepare("UPDATE conversations SET cwd=? WHERE number=3").run(folder);
	db.prepare(
		"INSERT INTO conversation_names SELECT rig,? FROM conversations WHERE number=3",
	).run(name);
	db.exec("COMMIT");
	await rowAction(win, 0);
	await click("Refresh list");
	const rows = win.locator(".session");
	const open = win.getByRole("button", { name: /Codex #3.*Linked/ });
	const more = (row) =>
		row.getByRole("button", { name: "Conversation actions" });
	await expect(rows.locator(".activity")).toHaveText(
		Array(5).fill("Not checked"),
	);
	await expect(
		rows.last().getByRole("button", { name: /Claude #5 personal/ }),
	).toHaveAttribute("title", /Claude #5/);
	await expect(rows).toHaveCount(5);
	await expect(win.locator(".here")).not.toContainText(folder);
	await expect(win.locator(".here")).not.toContainText("Herdr ↗");
	await shot("workers");
	await resize(560, 360);
	const second = more(rows.nth(1));
	await second.focus();
	await win.keyboard.press("Tab");
	await expect(open).toBeFocused();
	await expect(open.locator("bdi")).toHaveText(name);
	const hint = rows.nth(2).locator(".session-hint");
	assert.equal(
		await hint.evaluate((el) => getComputedStyle(el, "::before").content),
		JSON.stringify(name),
	);
	await expect(hint).toBeInViewport({ ratio: 1 });
	assert.ok(await hint.evaluate((el) => el.scrollHeight <= el.clientHeight));
	await shot("workers-focus");
	await expect(open).toBeInViewport({ ratio: 1 });
	await expect(open).toHaveAccessibleName(new RegExp(name));
	const focusedBounds = await open.boundingBox();
	for (const action of ["Pin", "Hold"]) {
		await win.keyboard.press("Tab");
		await expect(
			rows
				.nth(2)
				.getByRole("button", { name: `${action} ${name}`, exact: true }),
		).toBeFocused();
	}
	await win.keyboard.press("Tab");
	await expect(more(rows.nth(2))).toBeFocused();
	await expect(more(rows.nth(2))).toHaveCSS("opacity", "1");
	await expect(hint).toBeHidden();
	assert.deepEqual(await open.boundingBox(), focusedBounds);
	await expect(rows.nth(2)).toBeInViewport({ ratio: 1 });
	await shot("workers-narrow");
	const assertFits = async () => {
		for (const el of await rows.locator("button, .activity").all())
			assert.ok(
				await el.evaluate((node) => node.scrollWidth <= node.clientWidth),
			);
		const meta = await open.locator(".here-detail").boundingBox();
		const status = await open.locator(".activity").boundingBox();
		assert.ok(meta.x + meta.width <= status.x);
	};
	await assertFits();
	for (let i = 0; i < 3; i++) await win.keyboard.press("Shift+Tab");
	await expect(open).toBeFocused();
	const reads = () =>
		daemon.calls
			.filter((c) => !c.observer && c.method === "thread/read")
			.map((c) => c.params.threadId);
	const before = reads().length;
	// The name covers Go to anything at minimum size. Clicking it must not
	// reach the toolbar underneath or activate the conversation.
	const bounds = await hint.boundingBox();
	await hint.click({ position: { x: bounds.width - 60, y: 10 } });
	await expect(win.locator("dialog[open]")).toHaveCount(0);
	await second.focus();
	await win.keyboard.press("Tab");
	await expect(open).toBeFocused();
	await more(rows.nth(2)).click();
	await expect(win.locator(".conversation-actions .folder-path")).toHaveText(
		folder,
	);
	await click("Check");
	await expect(win.getByText(/#3 · Codex thread found/)).toBeVisible();
	assert.deepEqual(reads().slice(before), [threads[2].id]);
	daemon.fault = "id";
	await expect(rows.locator(".activity")).toHaveText(
		Array(5).fill("Not checked"),
	);
	await assertFits();
	await second.focus();
	await win.keyboard.press("Tab");
	await expect(open).toBeFocused();
	await rowAction(win, 2, "Open in Herdr ↗");
	await expect(win.getByText(/#3 · Session unavailable/)).toBeVisible();
	await second.press("Enter");
	await click("Check");
	await expect(win.getByText(/#2 · Session unavailable/)).toBeVisible();
	await click("Refresh list");
	await rowAction(win, 1, "Open in Herdr ↗");
	await expect(win.getByText(/#2 · Session unavailable/)).toBeVisible();
	assert.deepEqual(reads().slice(before), [
		threads[2].id,
		threads[2].id,
		threads[1].id,
		threads[1].id,
	]);
	await close();
});

test("after a restart the pilot can continue exactly the paused goal from the dashboard", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const db = seedTree(t, d.profile, d.database, []);
	await stopTrial(d.profile, "SIGKILL");
	const rig = crypto.randomUUID(),
		id = crypto.randomUUID(),
		turn = "01951395-4217-7000-8000-0123456789ab";
	const root = join(d.home, ".codex");
	const cwd = join(d.profile, "conversations", rig);
	mkdirSync(cwd, { recursive: true });
	const path = join(
		root,
		"sessions",
		`rollout-2026-01-02T03-04-05-${id}.jsonl`,
	);
	writeFileSync(path, "{}");
	const goal = {
		status: "paused",
		objective: "Check the editor on a small screen",
		updatedAt: 3,
	};
	daemon.threads.set(id, {
		id,
		sessionId: id,
		path,
		ephemeral: false,
		cwd,
		goal,
		status: { type: "idle" },
		turns: [
			{
				id: turn,
				startedAt: 2,
				completedAt: Math.floor(Date.now() / 1000),
				status: "completed",
				items: [],
			},
		],
	});
	db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,?,'codex',?,?,'Local')",
	).run(rig, `conversations/${rig}`, root, id);
	db.prepare("INSERT INTO see(rig,turn,phase) VALUES(?,?,?)").run(
		rig,
		turn,
		JSON.stringify({ Running: null }),
	);
	db.prepare("INSERT INTO team_pause(caller,goal) VALUES(1,?)").run(
		JSON.stringify(goal),
	);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	const button = win.getByRole("button", { name: "Continue goal" });
	await expect(button).toBeInViewport({ ratio: 1 });
	await expect(win.getByText("Goal paused", { exact: true })).toBeVisible();
	await expect(win.getByText(goal.objective)).toBeVisible();
	await d.shot("continue-goal");
	await d.resize(560, 360);
	await button.scrollIntoViewIfNeeded();
	await expect(button).toBeInViewport({ ratio: 1 });
	await d.shot("continue-small");
	const setters = () =>
		daemon.calls.filter((c) => c.method === "thread/goal/set");
	assert.equal(setters().length, 0);
	await button.click();
	await expect(button).toHaveCount(0);
	assert.deepEqual(
		setters().map((c) => c.params.threadId),
		[id],
	);
	await d.close();
});

test("Pause wakes and Resume wakes survive a Core and window restart", async (t) => {
	const d = desktop(t);
	let win = await d.launch();
	const control = (name) => win.getByRole("button", { name, exact: true });
	const paused = () => win.getByText("Automatic wakes paused", { exact: true });
	await control("Pause wakes").click();
	await expect(paused()).toBeVisible();
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	win = await d.launch(d.profile, undefined, [560, 360]);
	await expect(paused()).toBeInViewport({ ratio: 1 });
	await expect(control("Resume wakes")).toBeInViewport({ ratio: 1 });
	await d.shot("paused-wakes");
	await control("Resume wakes").click();
	await expect(control("Pause wakes")).toBeVisible();
	await expect(paused()).toHaveCount(0);
	await d.close();
	await stopTrial(d.profile);
	win = await d.launch();
	await expect(control("Pause wakes")).toBeVisible();
	await d.close();
});

test("a lost first launch is visible on the dashboard after restart", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	await d.create();
	daemon.fault = "lost";
	const first = "Review the design and check the final crossing on Friday.";
	await writeOnNode(win, first);
	await expect(win.getByText(/Codex launch uncertain/)).toBeVisible();
	await d.close();
	const reopened = await d.launch();
	await inspectPendingLaunch(reopened);
	await reopened.locator(".unsent-first summary").click();
	await expect(reopened.locator(".unsent-first p")).toHaveText(first);
	assert.equal(daemon.threads.size, 1);
	await d.close();
});

test("Codex and Claude stay distinct through page changes, lost receipts and restart", {
	timeout: 40000,
}, async (t) => {
	const {
		home,
		profile,
		database,
		launch,
		close,
		create,
		title,
		body,
		resize,
		shot,
	} = desktop(t);
	const { inventory } = account(home);
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await create();
	await title().fill("Authentication");
	await win.locator(".make-conversation").click();
	await win.locator(".ready-chat textarea").fill("Check the draft");
	await expect(win.locator(".ready-chat")).toContainText("Codex offline");
	await expect(win.locator(".ready-chat .write-send")).toBeDisabled();
	await expect(win.locator(".ready-chat textarea")).toHaveValue(
		"Check the draft",
	);
	const daemon = await sharedDaemon(t, home);
	await click("Conversation defaults");
	await expect(win.getByLabel("Codex Model")).toHaveValue("codex/gpt-test");
	await win.getByRole("dialog").getByText("Cancel").click();
	await win.locator("#page-1").hover();
	await click("Add child to Authentication");
	await title().fill("Rendering shaders");
	await body().fill("Private body marker");
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	const rows = () =>
		db
			.prepare(
				"SELECT rig,provider,session,cwd,node AS page FROM conversations JOIN links USING(rig) ORDER BY number",
			)
			.all();
	daemon.fault = "home";
	await writeOnNode(win, "Check the draft");
	await expect(win.locator(".ready-chat [role=status]")).toContainText(
		/Codex|started/,
	);
	assert.deepEqual(rows(), []);
	daemon.fault = "config";
	await writeOnNode(win, "Check the draft");
	await expect(win.locator(".ready-chat [role=status]")).toContainText(
		/Check the Rig executable/,
	);
	assert.deepEqual(rows(), []);
	assert.equal(
		daemon.calls.some((c) => c.method === "thread/start"),
		false,
	);
	daemon.fault = "";
	for (const [index, provider] of [
		"Claude",
		"Codex",
		"Claude",
		"Codex",
	].entries()) {
		await seedChat(win, provider.toLowerCase());
		if (index === 3) await win.locator(".more-here").click();
		await expect(
			win
				.getByRole("group", { name: `${provider} #${index + 3}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const original = rows();
	assert.deepEqual(
		original.map((r) => r.session),
		[
			inventory()[0].sessionId,
			[...daemon.threads.keys()][0],
			inventory()[1].sessionId,
			[...daemon.threads.keys()][1],
		],
	);
	for (const row of original) {
		assert.equal(row.page, 2);
		assert.equal(row.cwd, `conversations/${row.rig}`);
		assert.notEqual(row.rig, row.session);
	}
	await shot("codex-list");
	await resize(560, 360);
	await shot("codex-narrow");
	await resize(1120, 760);
	await title().fill("Renderer");
	await win.locator("#page-2").press("Alt+ArrowLeft");
	await expect(win.locator("nav > ul > li > .row > #page-2")).toBeVisible();
	daemon.fault = "lost";
	await writeOnNode(win, "Try a new task");
	await expect(win.getByText(/Codex launch uncertain/)).toBeVisible();
	await close();
	win = await launch();
	await inspectPendingLaunch(win);
	await win.getByRole("tab").nth(1).click();
	await expect(title()).toHaveValue("Renderer");
	await expect(body()).toHaveText("Private body marker");
	assert.deepEqual(rows().slice(1, 5), original);
	assert.equal(rows()[0].session, null);
	await expect(win.getByRole("button", { name: /Codex #2/ })).toBeDisabled();
	const check = async (identity) => {
		const more = win.locator(".more-here").filter({ hasText: /\d+ more/ });
		if (await more.isVisible()) await more.click();
		await rowAction(win, identity);
	};
	await check("Codex #2");
	await expect(win.getByText(/still uncertain/)).toBeVisible();
	await writeOnNode(win, "Check this too");
	await expect(win.getByRole("button", { name: "Start another" })).toHaveText(
		"Start another",
	);
	assert.equal(daemon.threads.size, 3);
	daemon.fault = "id";
	await check("Codex #4");
	await expect(win.getByText(/Session unavailable/)).toBeVisible();
	daemon.fault = "";
	await check("Codex #6");
	await expect(win.getByText(/Codex thread found/)).toBeVisible();
	assert.equal(
		daemon.calls.findLast((call) => !call.observer).params.threadId,
		original[3].session,
	);
	await win.locator("#page-1").click();
	await expect(win.locator(".session")).toHaveCount(1);
	await win.locator("#page-2").click();
	daemon.fault = "stall";
	await writeOnNode(win, "Start a different task");
	await click("Start another");
	await expect(win.getByText(/Codex launch uncertain/)).toHaveCount(2, {
		timeout: 9000,
	});
	await check("Claude #3");
	await expect(win.getByText(/Live session found/)).toBeVisible();
	assert.equal(daemon.threads.size, 4);
	daemon.fault = "lost-name";
	await writeOnNode(win, "One further task");
	await click("Start another");
	await expect(win.getByText(/Codex launch uncertain/)).toHaveCount(3);
	await close();
	win = await reopenTab(await launch(), 1);
	assert.equal(rows()[6].session, null);
	assert.equal(
		[...daemon.threads.values()].at(-1).name,
		`rig-${rows()[6].rig}`,
	);
	await check("Codex #8");
	await expect(win.getByText(/still uncertain/)).toBeVisible();
	assert.equal(daemon.threads.size, 5);
	assert.doesNotMatch(
		JSON.stringify(daemon.calls),
		/Private body marker|Rendering shaders|Renderer/,
	);
	const folders = [...original, rows()[0], ...rows().slice(5)]
		.filter((row) => row.provider === "codex")
		.map((row) => join(profile, row.cwd));
	for (const [i, call] of daemon.calls
		.filter((c) => c.method === "thread/start")
		.entries()) {
		const { developerInstructions } = call.params;
		assert.match(developerInstructions, /rig.* whoami/);
		// Only the three personal node starts after the two seeded Codex chats
		// receive a second workspace, even though all five link to this node.
		const cwd = folders[i];
		assert.deepEqual(call.params, {
			cwd,
			developerInstructions,
			...(i >= 2
				? {
						model: "gpt-test",
						config: { model_reasoning_effort: "medium" },
						runtimeWorkspaceRoots: [cwd, join(profile, "nodes/2")],
					}
				: {}),
		});
	}
	await close();
});

test("Codex keeps the confirmed ID when history stalls and blocks missing rollouts before Herdr", async (t) => {
	const { home, database, launch, create, close, shot } = desktop(t);
	account(home);
	const marker = join(home, "herdr-called");
	writeFileSync(
		join(home, ".local/bin/herdr-app"),
		'#!/bin/sh\necho called > "$HOME/herdr-called"\n',
		{ mode: 0o700 },
	);
	const daemon = await sharedDaemon(t, home);
	daemon.fault = "stall-history";
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await create();
	const receipt = await seedChat(win);
	assert.match(receipt.message, /Codex ID saved/);
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	const rows = () =>
		db.prepare("SELECT rig,session,nonce,pin FROM conversations").all();
	const original = rows();
	const [thread] = daemon.threads.values();
	assert.equal(original[0].session, thread.id);
	assert.equal(original[0].nonce, null);
	assert.equal(original[0].pin, null);
	await close();
	win = await reopenTab(await launch());
	const historyReads = () =>
		daemon.calls.filter((c) => c.params?.includeTurns).length;
	const blocked = async () => {
		if (await win.getByRole("button", { name: "Refresh list" }).count())
			await click("Refresh list");
		await rowAction(win, 0, "Open in Herdr ↗");
		await expect(win.getByText(/Codex history unavailable/)).toBeVisible();
		assert.deepEqual(rows(), original);
		assert.equal(existsSync(marker), false);
	};
	daemon.fault = "missing";
	await blocked();
	await shot("codex-history");
	assert.equal(historyReads(), 2);
	daemon.fault = "";
	await rowAction(win, 0);
	await expect(win.getByText(/Codex thread found/)).toBeVisible();
	assert.equal(historyReads(), 3);
	const path = thread.path;
	thread.path = join(home, `rollout-2026-01-02T03-04-05-${thread.id}.jsonl`);
	writeFileSync(thread.path, "outside");
	await blocked();
	thread.path = path;
	const held = join(home, "held");
	renameSync(path, held);
	thread.preview = "Prior message";
	await blocked();
	thread.preview = "";
	thread.status.type = "notLoaded";
	await blocked();
	renameSync(held, path);
	await rowAction(win, 0);
	await expect(win.getByText(/Codex thread found/)).toBeVisible();
	assert.equal(historyReads(), 3);
	assert.equal(daemon.threads.size, 1);
	assert.deepEqual(rows(), original);
	await close();
});

test("Claude launches stay on their page and uncertain replies never relaunch", {
	timeout: 40000,
}, async (t) => {
	const {
		home,
		launch,
		profile,
		create,
		title,
		shot,
		resize,
		close,
		database,
	} = desktop(t);
	const { inventory, flag } = account(home);
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await create();
	await title().fill("Authentication");
	const folder = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win
			.getByRole("group", { name: "Claude #1", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	await win.locator("#page-1").hover();
	await click("Add child to Authentication");
	await title().fill("Authentication");
	const child = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win
			.getByRole("group", { name: "Claude #2", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	flag("lost");
	flag("hidden");
	const third = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win.getByRole("button", { name: /Claude .*Uncertain/ }),
	).toBeDisabled();
	await shot("claude-uncertain");
	await win.locator(".make-conversation").click();
	await win
		.locator(".ready-chat select[aria-label=Model]")
		.selectOption("claude/opus");
	await expect(
		win.getByRole("group", { name: "Claude #4", exact: true }),
	).toBeVisible();
	await writeOnNode(win, "Check before launching");
	await expect(win.getByRole("button", { name: "Start another" })).toHaveText(
		"Start another",
	);
	assert.deepEqual(
		inventory().map((r) => r.cwd),
		[folder, child, third],
	);
	writeFileSync(join(child, "draft"), "safe");
	await title().fill("Security review");
	await win.locator("#page-2").press("Alt+ArrowLeft");
	await expect(win.locator("nav > ul > li > .row > #page-2")).toBeVisible();
	await close();
	flag("hidden", false);
	flag("lost", false);
	win = await reopenTab(await launch(), 1);
	await expect(title()).toHaveValue("Security review");
	const jobs = inventory();
	const last = jobs.at(-1);
	for (const conflicting of [
		[...jobs, { ...last, sessionId: crypto.randomUUID() }],
		[...jobs.slice(0, -1), { ...last, cwd: home }],
	]) {
		writeFileSync(join(home, "inventory.json"), JSON.stringify(conflicting));
		await rowAction(win, "Claude");
		await expect(win.getByText(/Launch still uncertain/)).toBeVisible();
		await expect(
			win.getByRole("button", { name: /Claude .*Uncertain/ }),
		).toBeDisabled();
		assert.deepEqual(inventory(), conflicting);
		await click("Refresh list");
		await expect(win.getByText(/Launch still uncertain/)).toHaveCount(0);
	}
	writeFileSync(join(home, "inventory.json"), JSON.stringify(jobs));
	await rowAction(win, "Claude");
	await expect(win.getByText(/Live session found/)).toBeVisible();
	await click("Refresh list");
	await shot("claude-list");
	await resize(560, 360);
	await shot("claude-narrow");
	await win.getByRole("button", { name: "Close conversation" }).click();
	flag("remap");
	await rowAction(win, "Claude #2", "Open in Herdr ↗");
	await expect(win.getByText(/Session unavailable/)).toBeVisible();
	flag("remap", false);
	await rowAction(win, "Claude #2", "Open in Herdr ↗");
	await expect(win.getByText(/Herdr App unavailable/)).toBeVisible();
	const fourth = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win
			.getByRole("group", { name: "Claude #5", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	assert.equal(inventory()[3].cwd, fourth);
	await win.locator("#page-2").press("Delete");
	await confirmDelete(win);
	await expect(
		win.getByRole("button", { name: /Undo deletion/ }),
	).toBeVisible();
	assert.equal(readFileSync(join(child, "draft"), "utf8"), "safe");
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(win.locator("#page-2")).toBeVisible();
	assert.equal(readFileSync(join(child, "draft"), "utf8"), "safe");
	const db = fixtureDatabase(database);
	const data = db
		.prepare(
			"SELECT node AS page,rig,session,account FROM conversations JOIN links USING(rig) ORDER BY number",
		)
		.all();
	db.close();
	assert.deepEqual(
		data.map((r) => r.page),
		[1, 2, 2, 2],
	);
	assert.equal(inventory().length, 4);
	for (const [i, row] of data.entries()) {
		assert.equal(row.account, "personal");
		assert.equal(row.session, inventory()[i].sessionId);
		assert.equal(`rig-${row.rig}`, inventory()[i].name);
		assert.notEqual(row.rig, row.session);
	}
	await close();
});

test("changed CCAM selection and timeouts release the editor without launching", async (t) => {
	const { home, launch, create, title, close } = desktop(t);
	const { flag } = account(home);
	const win = await launch();
	await create();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await click("All conversations");
	await click("+ New");
	await click("New Claude");
	await expect(win.getByText("personal", { exact: true })).toBeVisible();
	flag("switch");
	await click("Start in background");
	await expect(win.getByText(/account changed/)).toBeVisible();
	flag("stall");
	await click("+ New");
	await click("New Claude");
	await expect(win.getByText(/CCAM installation/)).toBeVisible({
		timeout: 8000,
	});
	await click("Cancel");
	await win.locator("#page-1").click();
	await title().fill("Still editable");
	await close();
	assert.ok(!existsSync(join(home, "inventory.json")));
});

test("Rig keeps explicit defaults across drafts and blocks a retired model", async (t) => {
	const d = desktop(t);
	account(d.home);
	const daemon = await sharedDaemon(t, d.home);
	const w = await d.launch();
	await d.create();
	await w.locator(".make-conversation").click();
	const gear = w.getByRole("button", { name: "Conversation defaults" });
	const dialog = w.getByRole("dialog", { name: "Conversation defaults" });
	const effort = w.locator(".ready-chat select[aria-label='Reasoning effort']");
	await expect(effort).toHaveValue("medium");
	await gear.click();
	await dialog.getByLabel("Codex Reasoning effort").selectOption("high");
	await expect(dialog.getByLabel("Claude Model")).toHaveValue("claude/opus");
	await d.shot("defaults");
	await dialog.getByText("Save defaults").click();
	await expect(effort).toHaveValue("high");
	await effort.selectOption("medium");
	await d.create();
	await w.locator(".make-conversation").click();
	await expect(effort).toHaveValue("high");
	daemon.model = "gpt-replacement";
	await gear.click();
	await expect(dialog).toContainText("Choose an available model");
	await dialog.getByText("Cancel").click();
	await w.locator(".ready-chat textarea").fill("Stay here");
	await expect(w.locator(".ready-chat .write-send")).toBeDisabled();
	await gear.click();
	await dialog.getByLabel("Codex Model").selectOption("codex/gpt-replacement");
	await dialog.getByText("Save defaults").click();
	await expect(w.locator(".ready-chat .write-send")).toBeEnabled();
	await d.close();
});
