import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import {
	desktop,
	desktopCheckout,
	inventedAct,
	seeDesktop,
	sharedDaemon,
} from "./fixture-pages.mjs";

test("a team starts folded and counts once and wait links open the named worker", async (t) => {
	const { d, win, button, publish, initial, rows } = await seeDesktop(t);
	const team = rows.slice(0, 3).map((row, i) => ({
		...row,
		pilot: i ? String(i) : undefined,
		section: i ? "Member" : "Asleep",
		activity: i === 2 ? "Working" : "Asleep",
		reason: i === 2 ? "Working" : "Asleep",
		watches: i === 2 ? [] : [String(i + 2)],
		action: null,
	}));
	await publish({ ...initial, rows: team });
	await expect(win.locator(".db-index")).toHaveCount(0);
	await expect(button("All conversations")).toBeVisible();
	const chats = win.locator(".rail-chat");
	await expect(chats).toHaveCount(1);
	await button("Show workers of Map the cliffs #1").click();
	await expect(chats).toHaveCount(3);
	await button("Hide workers of Map the cliffs #1").click();
	await expect(chats).toHaveCount(1);
	await expect(button("Fill sidebar with Conversations")).toContainText("1");
	await button("Show workers of Map the cliffs #1").click();
	await expect(chats).toHaveCount(3);
	const link = win.locator('.db-row[data-id="1"] .wait-links a');
	await expect(link).toHaveText(team[1].name);
	await expect(link.locator(".db-badge")).toHaveAttribute(
		"data-activity",
		"Asleep",
	);
	await link.click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await d.close();
});

test("a double click decides only one pilot change across two conversation rows", async (t) => {
	const { d, win, button, log, answer, publish, initial, rows } =
		await seeDesktop(t);
	const decisions = [];
	for (const accept of [true, false]) {
		const changes = rows.slice(2, 4).map((worker) => ({
			request: crypto.randomUUID(),
			worker,
			current: rows[0],
			proposed: rows[1],
			why: "Check the route.",
		}));
		await publish({ ...initial, pilotChanges: changes });
		const needs = win.locator(".db-toggle");
		await expect(needs).toHaveText("For you 6");
		await expect(win.locator(".rail-space em")).toHaveText("● 6");
		const action = button(accept ? "Change pilot" : "Keep pilot");
		await expect(action).toHaveCount(2);
		await answer("applied", { ...initial, pilotChanges: changes.slice(1) });
		const rect = await action.first().boundingBox();
		await win.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
		await expect(action).toHaveCount(1);
		await expect(needs).toHaveText("For you 5");
		const next = await action.boundingBox();
		await win.mouse.move(next.x + next.width / 2, next.y + next.height / 2);
		await win.mouse.down({ clickCount: 2 });
		await win.mouse.up({ clickCount: 2 });
		decisions.push({ request: changes[0].request, accept });
		assert.deepEqual((await log()).clicks, decisions);
		await answer("applied", initial);
		await action.press("Enter");
		await expect(action).toHaveCount(0);
		await expect(needs).toHaveText("For you 4");
		decisions.push({ request: changes[1].request, accept });
		assert.deepEqual((await log()).clicks, decisions);
	}
	await d.close();
});

test("same-name conversations open distinct drafts and a double click acknowledges only one result", async (t) => {
	const { d, win, button, log, answer, publish, initial, rows } =
		await seeDesktop(t);
	const twins = [1, 3].map((id) => ({
		...rows[0],
		id: String(id),
		name: "Review",
	}));
	const pair = { ...initial, rows: twins };
	await publish(pair);
	await d.resize(560, 360);
	const open = (id) =>
		win.getByRole("link", { name: `Open Review #${id}`, exact: true }).click();
	const reply = win.getByRole("textbox", { name: "Message" });
	for (const id of [1, 3]) {
		await expect(win.locator(`.db-row[data-id="${id}"] .db-number`)).toHaveText(
			`#${id}`,
		);
		await expect(button(`Done Review #${id}`)).toBeVisible();
	}
	await d.shot("same-name");
	await open(3);
	await expect(win.locator(".chat-bar")).toContainText("#3 ·");
	await reply.fill("Only for the second worker");
	await button("Back").click();
	await open(1);
	await expect(reply).toHaveValue("");
	await button("Back").click();
	await open(3);
	await expect(reply).toHaveValue("Only for the second worker");
	await reply.clear();
	await button("Back").click();
	await d.resize(760, 680);
	const finished = (id) => ({
		...pair,
		rows: twins.map((row) =>
			row.id === id
				? {
						...row,
						section: "Done recently",
						reason: "Done",
						activity: "Done",
						action: "Undo",
						history: "9",
					}
				: row,
		),
	});
	await answer("applied", finished("3"));
	await button("Done Review #3").press("Enter");
	await expect(button("Undo Review #3")).toBeVisible();
	assert.deepEqual((await log()).clicks, [
		{ id: "3", turn: "a", history: "7", action: "Done" },
	]);
	await answer("applied", pair);
	await button("Undo Review #3").click();
	await expect(button("Done Review #3")).toBeVisible();

	// Let the reply move the next result under the pointer between presses.
	await answer("applied", finished("1"));
	const rect = await button("Done Review #1").boundingBox();
	await win.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
	await expect(button("Undo Review #1")).toBeVisible();
	assert.deepEqual(await button("Done Review #3").boundingBox(), rect);
	await win.mouse.down({ clickCount: 2 });
	await win.mouse.up({ clickCount: 2 });
	await expect(button("Done Review #3")).toBeVisible();
	assert.deepEqual((await log()).clicks.slice(2), [
		{ id: "1", turn: "a", history: "7", action: "Done" },
	]);
	await d.close();
});

test("See dashboard follows Core through lost replies, navigation and put-away Undo", async (t) => {
	const { d, win, button, log, answer, publish, initial, rows, away } =
		await seeDesktop(t);
	const done = button("Done Map the cliffs #1");
	assert.equal((await log()).reads[0], 1);
	const fonts = await win.evaluate(async () => {
		await document.fonts.ready;
		return [...document.fonts]
			.filter((f) => f.family === "DashboardInter")
			.map((f) => f.status);
	});
	assert.deepEqual(
		(await win.consoleMessages())
			.filter((m) => /content security policy/i.test(m.text()))
			.map((m) => m.text()),
		[],
	);
	assert.deepEqual(fonts, ["loaded"]);
	await d.shot("dashboard-wide");
	await d.resize(760, 680);
	await d.shot("dashboard-narrow");
	const before = (await log()).reads.length;
	await win.evaluate((s) => {
		window.fixture.publish(s);
		window.fixture.publish(s);
		window.fixture.publish({
			...s,
			checked: 10,
			checkedIds: s.checkedIds.slice(0, 10),
			failed: [{ id: "11", name: "Archived" }],
		});
	}, initial);
	await expect(win.getByText(/Checked 10 of 11/)).toBeVisible();
	assert.equal((await log()).reads.length - before, 2);
	const first = win.locator('.db-name a[href="#conversation/1"]');
	await done.focus();
	await publish();
	await expect(win.getByText(/updates paused/)).toBeVisible();
	await expect(done).toHaveCount(0);
	await expect(win.locator(".db-row")).toHaveCount(10);
	await expect(first).toBeFocused();
	await publish(initial);
	await expect(done).toBeVisible();
	await expect(first).toBeFocused();
	await expect(first).toBeInViewport();
	assert.deepEqual((await log()).clicks, []);
	const recent = {
		...initial,
		rows: [
			{
				...rows[0],
				history: "9",
				section: "Done recently",
				reason: "Done",
				activity: "Done",
				action: "Undo",
			},
			...rows.slice(1),
		],
	};
	await answer("failed", initial);
	await done.click();
	await expect(win.locator(".db-warning[role=alert]")).toBeVisible();
	await answer("unknown", recent);
	await done.click();
	const undo = button("Undo Map the cliffs #1");
	await expect(undo).toBeVisible();
	assert.deepEqual((await log()).clicks.slice(1), [
		{ id: "1", turn: "a", history: "7", action: "Done" },
	]);
	await answer("stale", recent);
	await undo.click();
	await expect(win.getByText(/Undo was not applied/)).toBeVisible();
	await answer("applied", initial);
	await undo.click();
	await expect(done).toBeVisible();
	await win.evaluate((s) => window.fixture.answer("applied", s, true), recent);
	await done.dblclick();
	await win.evaluate(() => window.fixture.release());
	await expect(undo).toBeVisible();
	assert.equal((await log()).clicks.length, 5);
	await expect(win.locator(".db-warning[role=alert]")).toHaveCount(0);
	await win.evaluate((s) => window.fixture.publish(s), initial);
	const last = win.locator('.db-name a[href="#conversation/10"]');
	await last.focus();
	const scroll = () => win.locator(".db-list").evaluate((e) => e.scrollTop);
	const top = await scroll();
	assert.ok(top > 0);
	await last.click();
	await button("Journal").click();
	await button("Actions").click();
	const events = win.locator(".see-event strong");
	await expect(events).toHaveText([
		"Interrupted by you",
		"Resumed",
		"Interrupted by you",
	]);
	const updated = [
		{ history: "10", at: 1798000100, actor: "You", event: "Done", turn: "b" },
		...initial.events,
	];
	await publish({ ...initial, events: updated });
	await expect(events).toHaveText([
		"Interrupted by you",
		"Resumed",
		"Interrupted by you",
		"Done by you",
	]);
	assert.equal((await log()).histories.at(-1), "10");
	await button("Back").click();
	await expect(last).toBeFocused();
	assert.equal(await scroll(), top);
	await last.click();
	await expect(button("Journal")).toHaveAttribute("aria-pressed", "true");
	await button("Actions").click();
	const arrivals = Array.from({ length: 10 }, (_, i) => ({
		...rows[0],
		id: String(12 + i),
		name: "Review",
	}));
	await publish({
		...initial,
		rows: [...arrivals, ...rows],
		checked: 21,
		total: 21,
		checkedIds: [...initial.checkedIds, ...arrivals.map((r) => r.id)],
		events: updated,
	});
	await expect(win.locator(".db-row")).toHaveCount(20);
	await expect(events).toHaveText([
		"Interrupted by you",
		"Resumed",
		"Interrupted by you",
		"Done by you",
	]);
	await button("Back").click();
	await expect(last).toBeFocused();
	await expect(last).toBeInViewport({ ratio: 1 });
	await last.click();
	await publish({
		...initial,
		rows: [...rows.slice(0, 9), { ...rows[0], name: rows[9].name, id: "10" }],
	});
	await expect(win.locator('.db-row[data-id="10"]')).toHaveAttribute(
		"data-section",
		"Your turn",
	);
	await button("Back").click();
	await expect(last).toBeVisible();
	await expect(last).toBeFocused();
	await expect(last).toBeInViewport();
	const secondNode = win.locator('.db-list a[href="#node/1"]').last();
	await expect(win.locator('.db-list a[href="#node/1"]')).toHaveCount(2);
	await secondNode.focus();
	const atNode = await scroll();
	await secondNode.click();
	await expect(d.title()).toHaveValue("Coastal walks");
	await button("Back").click();
	await expect(secondNode).toBeFocused();
	assert.equal(await scroll(), atNode);
	await win.locator(".db-top").first().dblclick();
	await expect(d.title()).toHaveValue("Coastal walks");
	await button("Conversations").click();
	await button("All conversations").click();
	await expect(win.locator(".past-badge").first()).toHaveAttribute(
		"title",
		"Finished",
	);
	await expect(win.locator(".directory .activity")).not.toHaveText([
		"Finished",
	]);
	await answer("applied", { ...initial, putAwayUndo: [] });
	await button("Undo").click();
	await expect(button("Undo")).toHaveCount(0);
	assert.deepEqual((await log()).clicks.at(-1), away);
	await win.locator("#page-3").click();
	await button("Close Coastal walks").click();
	await button("Conversations").click();
	await button("Collapse Coastal walks").click();
	await d.close();
	const reopened = await d.launch();
	await expect(reopened.locator(".db-row").first()).toBeVisible();
	await expect(
		reopened.getByRole("button", { name: "Expand Coastal walks" }),
	).toBeVisible();
	for (const name of [
		"All conversations",
		"+ New",
		"New Claude",
		"Start in background",
		"Conversations",
	])
		await reopened.getByRole("button", { name, exact: true }).click();
	await reopened.evaluate((s) => window.fixture.publish(s), {
		...initial,
		terminal: [{ id: "12", name: "Pack a lunch" }],
	});
	await reopened.getByRole("link", { name: "Open Pack a lunch" }).click();
	const creates = join(d.home, "creates");
	await expect(reopened.locator(".chat")).toBeVisible();
	assert.equal(existsSync(creates), false);
	await d.close();
});

test("Act panel sends once, keeps drafts and exposes the exact approval and uncertain delivery", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	const daemon = await sharedDaemon(t, d.home);
	const preload = join(checkout, "desktop/preload.cjs");
	const marker = "onClose: (drain) => {";
	writeFileSync(
		preload,
		readFileSync(preload, "utf8").replace(
			marker,
			`...(${inventedAct.toString()})(contextBridge),\n${marker}`,
		),
	);
	const win = await d.launch(d.profile, undefined, [1440, 850]);
	const button = (name) => win.getByRole("button", { name, exact: true });
	const field = win.getByRole("textbox", { name: "Message" });
	const calls = async (kind) =>
		(await win.evaluate(() => window.actTrial.calls())).filter(
			(r) => r.kind === kind,
		);
	const publish = (patch) =>
		win.evaluate((s) => window.actTrial.publish(s), patch);
	for (const name of ["All conversations", "+ New", "New Codex", "Start Codex"])
		await button(name).click();
	const row = win.locator(".session-open").first();
	await expect(row).toBeVisible();
	const [thread] = daemon.threads.values();
	thread.turns = [
		{
			id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
			completedAt: 15,
			status: "completed",
			items: [
				{
					type: "userMessage",
					clientId: null,
					content: [{ type: "text", text: "Where do we start?" }],
				},
				{
					type: "agentMessage",
					phase: "final_answer",
					text: "Start at the lighthouse and follow the coastal path.",
				},
			],
		},
	];
	await row.click();
	await expect(field).toHaveValue("From Core");
	await expect(win.getByText("Where do we start?")).toBeVisible();
	// Delivery on the same turn must refresh history without a See change.
	const steer = {
		client: crypto.randomUUID(),
		id: "51",
		text: "Take the ferry",
		mode: "Now",
	};
	daemon.fault = "id";
	await win.evaluate((a) => window.actTrial.delivered(a), steer);
	await expect(win.locator(".chat-error")).toContainText(
		"Showing earlier history",
	);
	await expect(win.locator(".outgoing")).toContainText(steer.text);
	daemon.fault = undefined;
	thread.turns[0].items.push({
		type: "userMessage",
		clientId: steer.client,
		content: [{ type: "text", text: steer.text }],
	});
	daemon.changed(thread);
	await expect(win.locator(".outgoing")).toHaveCount(0);
	await expect(win.getByText(steer.text, { exact: true })).toHaveCount(1);
	await publish({ attempts: [] });
	await field.fill("Keep this draft");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("Keep this draft");
	await button("Close conversation").click();
	await row.click();
	await expect(field).toHaveValue("Keep this draft");
	await field.press("Enter");
	await expect(win.locator(".outgoing")).toContainText("Queued");
	await button("Stop reply").click();
	await expect(win.getByText(/1 message waits/)).toBeVisible();
	await button("Remove").click();
	await expect(win.locator(".outgoing")).toHaveCount(0);
	await button("Resume").click();
	await button("Stop reply").click();
	await expect(button("Resume")).toBeVisible();
	await win.evaluate(() => {
		window.actTrial.lose();
		window.actTrial.pause();
	});
	await field.fill("Look at the tide first");
	await field.press("Enter");
	await expect.poll(async () => (await calls("send")).length).toBe(2);
	await field.fill("And the weather");
	await win.evaluate(() => window.actTrial.release());
	await expect(win.getByText("This may not have arrived")).toBeVisible();
	await expect(field).toHaveValue("And the weather");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("And the weather");
	assert.deepEqual(
		(await calls("send")).map((r) => r.mode),
		["Later", "Now"],
	);
	await button("Back").click();
	await button("Conversations").click();
	await win.getByRole("button", { name: /Codex #1 · Check delivery/ }).click();
	await expect(win.getByText("Look at the tide first")).toBeVisible();
	await button("Send again").click();
	assert.equal((await calls("retry")).length, 0);
	await button("Send anyway").click();
	await expect(win.locator(".outgoing")).toHaveCount(0);
	assert.notEqual(
		(await calls("retry"))[0].client,
		(await calls("send"))[1].client,
	);
	const prompt = {
		kind: "command",
		key: "a",
		command: "printf 'Check the tide' > tide.txt\necho done\u202e",
		cwd: "/walks",
		environmentId: "local",
		reason: "Save a plan?",
		networkApprovalContext: null,
		additionalPermissions: null,
		accept: true,
		answering: false,
	};
	await publish({ requests: [prompt] });
	await expect(win.locator(".permission pre")).toHaveText(
		prompt.command.replace("\u202e", "⟦U+202E⟧"),
	);
	await win.evaluate(() => window.actTrial.news(false));
	await expect(button("Allow")).toBeDisabled();
	await win.locator(".composer textarea").fill("New instruction");
	await expect(button("Send now")).toBeEnabled();
	await win.locator(".composer textarea").fill("");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("");
	await win.evaluate(() => window.actTrial.news(true));
	await expect(button("Allow")).toBeEnabled();
	for (let i = 0; i < 90; i++) await win.evaluate(() => window.actTrial.news());
	// Saving the draft advances the change token. Repeated news for the
	// same token must never trigger another permission lookup.
	const current = await win.evaluate(() => window.actTrial.snapshot().change);
	const inspections = (await calls("inspect")).map((call) => call.change);
	assert.ok(inspections.includes(current));
	assert.equal(new Set(inspections).size, inspections.length);
	await d.shot("act-wide");
	await d.resize(760, 680);
	await d.shot("act-narrow");
	await button("Allow").hover();
	await win.mouse.down();
	await publish({
		requests: [{ ...prompt, key: "new", reason: "New command" }],
	});
	await expect(win.getByText("New command")).toBeVisible();
	await win.mouse.up();
	assert.equal((await calls("answer")).length, 0);
	await button("Deny").click();
	await expect(button("Deny")).toHaveCount(0);
	await publish({ requests: [{ ...prompt, key: "b" }] });
	await button("Allow").click();
	await expect(button("Allow")).toHaveCount(0);
	assert.deepEqual(
		(await calls("answer")).map((r) => [r.key, r.decision]),
		[
			["new", "decline"],
			["b", "accept"],
		],
	);
	await field.fill("My local draft");
	await publish({ warning: "News during typing" });
	await expect(win.getByText("News during typing")).toBeVisible();
	await expect(field).toHaveValue("My local draft");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("My local draft");
	// A pressed control belongs to the change that was on screen.
	const stop = button("Stop reply");
	const before = (await calls("stop")).length;
	await stop.hover();
	await win.mouse.down();
	await publish({ warning: "New information" });
	await expect(win.getByText("New information")).toBeVisible();
	await win.mouse.up();
	await expect(stop).toBeEnabled();
	assert.equal((await calls("stop")).length, before);
	await win.evaluate(() => window.actTrial.lose());
	await stop.click();
	await expect(button("Resume")).toBeEnabled();
	await publish({ warning: "Updated after stop" });
	await expect(win.getByText("Updated after stop")).toBeVisible();
	await expect(win.getByText(/Checking what happened/)).toHaveCount(0);
	assert.equal((await calls("stop")).length, before + 1);
	await button("Resume").click();
	await expect(stop).toBeEnabled();

	// A pre-send autosave must never clean the new editor, even on identical text.
	await win.evaluate(() => window.actTrial.pause());
	await field.fill("A");
	await expect.poll(async () => (await calls("edit")).at(-1).text).toBe("A");
	await field.fill("AB");
	await field.press("Enter");
	await field.fill("A");
	await win.evaluate(() => window.actTrial.release());
	await expect.poll(async () => (await calls("send")).at(-1).text).toBe("AB");
	await expect(stop).toBeEnabled();
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("A");
	assert.equal((await calls("send")).filter((r) => r.text === "AB").length, 1);
	await button("Close conversation").click();
	await button("Conversations").click();
	await button("All conversations").click();
	await button("Close conversation").click();
	await row.click();
	await expect(field).toHaveValue("A");

	// A rejected send cannot certify a preceding edit whose reply and readback were lost.
	await win.evaluate(() => {
		window.actTrial.loseEditThenRefuse();
		window.actTrial.pause();
	});
	await field.fill("B");
	await expect.poll(async () => (await calls("edit")).at(-1).text).toBe("B");
	await field.fill("A");
	await field.press("Enter");
	await win.evaluate(() => window.actTrial.release());
	await expect.poll(async () => (await calls("send")).at(-1).text).toBe("A");
	await expect(field).toHaveValue("A");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("A");

	// A later refresh must not bring the submitted words back.
	await field.fill("Last message");
	await field.press("Enter");
	await expect
		.poll(async () => (await calls("send")).at(-1).text)
		.toBe("Last message");
	await publish({ warning: "After submission" });
	await expect(win.getByText("After submission")).toBeVisible();
	await expect(field).toHaveValue("");
	assert.equal(await win.evaluate(() => window.actTrial.snapshot().draft), "");
	assert.equal((await calls("remove"))[0].queue, "q");
	const closed = win.waitForEvent(
		"console",
		(msg) => msg.text() === "Saved at close",
	);
	await field.fill("Keep at close");
	await Promise.all([closed, d.close()]);
});

async function residents(win) {
	// All three visit Coastal walks. Only the first and third live on Distances.
	const main = await win.evaluate(async () => {
		const { rows } = await window.pages.snapshot();
		for (const { key } of [rows[0], rows[2]])
			await window.pages.organize({
				action: "move",
				rig: key,
				previous: null,
				main: false,
				node: 3,
			});
		await window.pages.organize({
			action: "choose",
			previous: null,
			rig: rows[0].key,
			node: 3,
		});
		return rows[0].key;
	});
	await expect(
		win.locator(".rail-row").filter({ hasText: "Distances" }),
	).toBeVisible();
	return main;
}

test("sidebar opens the selected resident on Home and keeps visits and standalone chats distinct", async (t) => {
	const { d, win, button } = await seeDesktop(t, "few");
	const main = await residents(win);
	const row = (name) =>
		win.locator(".rail-chat .rail-row").filter({ hasText: name });
	await win.locator("#page-1").click();
	await d.body().fill("Keep this note while checking the route.");
	await row("Check train times").click({ modifiers: ["Control"] });
	await expect(
		win.getByRole("tab", { name: "Check train times" }),
	).toHaveAttribute("aria-selected", "false");
	await expect(d.title()).toHaveValue("Coastal walks");
	await row("Check train times").click();
	await expect(win.locator(".here .chat textarea")).toBeVisible();
	await win.mouse.move(650, 250);
	await d.shot("sidebar-resident");
	await expect(d.title()).toHaveValue("Distances");
	await expect(
		win.getByLabel("Main conversation", { exact: true }),
	).toHaveValue(main);
	await expect(
		win.locator(".here .session-open[aria-expanded=true]"),
	).toContainText("Check train times");
	await expect(row("Check train times")).toHaveAttribute(
		"aria-current",
		"true",
	);
	await button("Back").click();
	await expect(d.body()).toHaveText("Keep this note while checking the route.");
	await button("Forward").click();
	await expect(d.title()).toHaveValue("Distances");
	await expect(
		win.locator(".here .session-open[aria-expanded=true]"),
	).toContainText("Check train times");
	await row("Find a walking route").press("Enter");
	await expect(win.locator(".chat[data-middle=true]")).toBeVisible();
	await expect(row("Find a walking route")).toHaveAttribute(
		"aria-current",
		"true",
	);
	await d.close();
});

test("dashboard, pins, All and search open the exact resident at Home", async (t) => {
	const { d, win, button } = await seeDesktop(t, "few");
	const main = await residents(win);
	const name = "Check train times";
	const opened = win.locator(".here .session-open[aria-expanded=true]");
	async function atHome() {
		await expect(d.title()).toHaveValue("Distances");
		await expect(opened).toContainText(name);
		await expect(
			win.getByLabel("Main conversation", { exact: true }),
		).toHaveValue(main);
	}
	const link = win.getByRole("link", {
		name: "Open Check train times #3",
		exact: true,
	});
	await link.hover();
	await win
		.locator('.db-row[data-id="3"]')
		.getByRole("button", { name: "Pin Check train times" })
		.click();
	await link.click();
	await expect(win.locator(".document .chat textarea")).toBeVisible();
	await atHome();
	const draft = win.locator(".here .chat textarea");
	await draft.fill("Check the last return train");
	await d.shot("dashboard-home");
	await button("Back").click();
	await expect(link).toBeFocused();
	await link.click({ modifiers: ["Alt"] });
	await atHome();
	await expect(draft).toHaveValue("Check the last return train");
	await button("Back").click();
	await win
		.locator("#pinned")
		.getByRole("button", { name, exact: true })
		.click();
	await atHome();
	await button("All conversations").click();
	const result = win
		.locator(".directory .session-open")
		.filter({ hasText: name });
	await result.press("Enter");
	await atHome();
	await button("Back").click();
	await expect(result).toBeVisible();
	await result.dblclick({ delay: 60 });
	await atHome();
	await expect(draft).toHaveValue("Check the last return train");
	await expect(button("Open in middle")).toHaveCount(0);
	await opened.dblclick({ delay: 55 });
	await expect(d.title()).toHaveValue("Distances");
	await expect(win.locator(".chat")).toHaveCount(0);
	await win.locator(".here .session-open").filter({ hasText: name }).dblclick();
	await atHome();
	await expect(draft).toHaveValue("Check the last return train");
	await button("Nodes").click();
	await win.locator('.nodes [data-node="1"] a[href="#conversation/3"]').click();
	await atHome();
	await win.locator("#page-1").click();
	await win.locator(".here .session-open").filter({ hasText: name }).click();
	await atHome();
	await button("Conversations").click();
	await win.keyboard.press("Control+k");
	const query = win.locator(".finder").getByRole("textbox");
	await query.fill(name);
	await query.press("Enter");
	await atHome();
	await expect(draft).toHaveValue("Check the last return train");
	await button("New conversation").click();
	const first = win.locator(".ready-chat textarea");
	await first.fill("Unsent first message");
	const number = await win.evaluate(
		async () =>
			(await window.pages.snapshot()).rows.find((r) => r.ready).number,
	);
	await button("All conversations").click();
	await win.keyboard.press("Control+k");
	await query.fill(`#${number}`);
	await query.press("Enter");
	await expect(d.title()).toHaveValue("Distances");
	await expect(first).toHaveValue("Unsent first message");
	await d.close();
});
