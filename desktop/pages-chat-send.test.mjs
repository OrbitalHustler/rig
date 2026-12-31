import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	askPerson,
	assignmentTurn,
	busyConversation,
	desktop,
	fixtureDatabase,
	fixtures,
	nameConversations,
	openQuestions,
	question,
	reopenTab,
	seedChat,
	seedTree,
	sharedDaemon,
	stopTrial,
} from "./fixture-pages.mjs";

for (const phase of ["status", "resume", "saturated", "disconnect"])
	test(`Closing Chat releases the live socket during ${phase}`, async (t) => {
		const d = desktop(t);
		const daemon = await sharedDaemon(t, d.home);
		fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
		const win = await d.launch();
		const click = (name) =>
			win.getByRole("button", { name, exact: true }).click();
		await d.create();
		await seedChat(win, "codex");
		await expect(win.locator(".session-open")).toBeVisible();
		const [a] = daemon.threads.values();
		a.status = { type: "active", activeFlags: [] };
		a.turns = [
			{
				...assignmentTurn(crypto.randomUUID(), "Read this"),
				status: "inProgress",
				completedAt: null,
			},
		];
		daemon.holdStatus = phase !== "resume";
		daemon.stallResume = phase === "resume";
		const resumed = () =>
			daemon.calls.filter((c) => c.method === "thread/resume").length;
		await win.locator(".session-open").first().click();
		await expect
			.poll(() => (daemon.holdStatus ? !!daemon.status : resumed() === 1))
			.toBe(true);
		daemon.details = [];
		if (phase === "saturated" || phase === "disconnect") {
			const db = fixtureDatabase(d.database);
			const { rig } = db.prepare("SELECT rig FROM conversations").get();
			db.close();
			await win.evaluate(
				({ rig, turn }) => {
					for (const item of ["a", "b", "c"])
						void window.pages.talk(rig, { kind: "detail", turn, item });
				},
				{ rig, turn: a.turns[0].id },
			);
			await expect.poll(() => daemon.details.length).toBe(3);
		}
		if (phase === "disconnect") await d.crash();
		else await click("Close conversation");
		await expect.poll(() => daemon.left, { timeout: 1800 }).toBe(true);
		for (const release of daemon.details) release();
		assert.equal(resumed(), daemon.holdStatus ? 0 : 1);
		if (phase !== "disconnect") await d.close();
	});

test("Codex panel keeps drafts and receipts with their original conversation", async (t) => {
	const {
		home,
		profile,

		probe,
		launch,
		database,
		create,
		title,
		body,

		resize,
		shot,
		close,
		rows,
	} = desktop(t);
	const daemon = await sharedDaemon(t, home);
	fixtures.set(profile, serve(profile, { HOME: home }, false));
	let win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	await title().fill("Notes");
	await create();
	await title().fill("Authentication");
	for (let i = 1; i <= 2; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	await close();
	const db = nameConversations(database, "Session tests");
	win = await reopenTab(await launch(), 1);
	t.after(() => db.close());
	const sessions = win.locator(".session");
	await expect(sessions.getByText("Session tests")).toHaveCount(2);
	const open = (number) =>
		win
			.getByRole("group", { name: `Codex #${number}`, exact: true })
			.getByRole("button", { name: /^Session tests Codex #/ })
			.click();
	const [a, b] = daemon.threads.values();
	function turn(text, answer, clientId = crypto.randomUUID()) {
		return {
			id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
			completedAt: 12,
			status: "completed",
			items: [
				{ type: "userMessage", clientId, content: [{ type: "text", text }] },
				{ type: "agentMessage", phase: "final_answer", text: answer },
			],
		};
	}
	const text = " Check the refresh path.\nInclude both tabs. ✓\n";
	a.turns = [turn(text, "Earlier result <img src=x>")];
	b.turns = [turn("Which tests passed?", "Both tabs stayed signed in.")];
	const draft = win.getByRole("textbox", { name: "Message" });
	const panel = win.getByRole("region", { name: "Codex conversation" });
	const history = panel.locator(".history");
	const send = button("Queue");

	const adds = () =>
		daemon.calls
			.filter((c) => c.method === "thread/queue/add")
			.map((c) => c.params);
	await open(1);
	await expect(history).toContainText("<img src=x>");
	await expect(history.locator("img")).toHaveCount(0);
	await draft.fill(text);
	await button("Journal").click();
	await expect(draft).toHaveValue(text);
	await button("Close journal").click();
	daemon.hold = a.id;
	daemon.changed(a);
	await expect.poll(() => typeof daemon.release).toBe("function");
	await open(2);
	await expect(history).toContainText("Both tabs");
	await draft.fill("Keep this draft");
	daemon.hold = null;
	a.turns = [...a.turns, turn("Try again", "Updated result")];
	daemon.changed(a);
	await open(1);
	await expect(history).toContainText("Updated result");
	daemon.release();
	await expect(history).toContainText("Updated result");
	await expect(draft).toHaveValue(text);
	let finish;
	daemon.add = (params, reply) => {
		finish = () => {
			daemon.queue = [{ ...params, id: "accepted" }];
			reply({ queuedSubmission: daemon.queue[0] });
		};
	};
	await send.dblclick();
	await expect.poll(() => adds().length).toBe(1);
	assert.equal(adds()[0].threadId, a.id);
	assert.deepEqual(adds()[0].input, [{ type: "text", text }]);
	await open(2);
	await expect(draft).toHaveValue("Keep this draft");
	await body().click();
	await win.keyboard.insertText("Check token rotation");
	await expect
		.poll(
			() =>
				db.prepare("SELECT body FROM pages WHERE title='Authentication'").get()
					.body,
		)
		.toContain("Check token rotation");
	assert.equal(probe().status, "healthy");
	await rows().getByText("Notes").click();
	await expect(panel).toHaveCount(0);
	await rows().getByText("Authentication").click();
	await open(1);
	await expect(draft).toBeEditable();
	await expect(panel).toContainText("Sending");
	await open(2);
	finish();
	await expect(draft).toHaveValue("Keep this draft");
	await open(1);
	await expect(panel).toContainText("Queued");
	await expect(draft).toHaveValue("");
	await expect(history).toContainText("Updated result");
	// A live refresh reads turn headers without reopening the thread.
	a.turns.push(a.turns[0]);
	daemon.changed(a);
	await expect(panel).toContainText("Showing earlier history");
	await expect(panel).toContainText("Queued");
	a.turns.pop();
	daemon.queue = [];
	a.turns.push(
		turn(
			text,
			"Only one request rotated the token. Both tabs received the updated session.",
			adds()[0].clientUserMessageId,
		),
	);
	daemon.changed(a);
	await expect(history).toContainText("Only one request");
	await expect(panel.locator(".outgoing")).toHaveCount(0);
	await draft.fill("What about expired sessions?");
	await shot("chat");
	await resize(760, 680);
	await shot("chat-compact");
	await resize(1120, 760);
	daemon.add = (_params, _reply, drop) => drop();
	await send.click();
	await expect(panel.locator(".outgoing")).toContainText("Checking");
	assert.equal(adds().length, 2);
	await close();
	assert.equal(
		readdirSync(profile).filter((n) => n.startsWith(".chat-")).length,
		0,
	);
	const reopened = await launch();
	await reopened
		.getByRole("button", { name: /Check delivery/ })
		.first()
		.click();
	await expect(reopened.getByRole("textbox", { name: "Message" })).toHaveValue(
		"",
	);
	// Act can return both bubbles before the transcript replaces the first.
	await expect(reopened.locator(".history")).toContainText(
		"Only one request rotated",
	);
	await expect(reopened.locator(".outgoing")).toHaveCount(1);
	await expect(reopened.locator(".outgoing")).toContainText(
		"What about expired sessions?",
	);
	assert.equal(adds().length, 2);
	await close();
});

test("Reply settles just its question at acceptance and Remove reopens it in both windows", async (t) => {
	const chat = await busyConversation(t);
	const { win, d, later, field } = chat;
	const id = await askPerson(chat, "First choice?");
	const other = await openQuestions(chat);
	await question(win, id).getByRole("button", { name: "Reply" }).click();
	await expect(field).toBeFocused();
	await expect(
		win.getByRole("button", { name: "Queue message", exact: true }),
	).toBeVisible();
	const sibling = await askPerson(chat, "One more choice?");
	await expect(
		other.locator('section[aria-label="Your turn"] h2 span'),
	).toHaveText("2");
	await expect(win.locator(".reply-target")).toContainText("First choice?");
	await later("Take the shorter route.");
	await expect(question(other, id)).toHaveCount(0);
	await expect(question(other, sibling)).toBeVisible();
	await expect(other.locator(".db-toggle")).toHaveText("For you 1");
	await expect(win.locator(".reply-target")).toHaveCount(0);
	await win.locator(".remove-queued").click();
	await expect(question(other, id)).toContainText("Reply removed");
	await win
		.getByRole("button", { name: "Conversations", exact: true })
		.first()
		.click();
	for (const w of [win, other]) {
		await expect(question(w, id)).toContainText("Reply removed");
		await expect(question(w, sibling).locator(".reply-issue")).toHaveCount(0);
		await expect(w.locator(".db-toggle")).toHaveText("For you 2");
	}
	await d.close();
});

for (const [outcome, reason] of [
	["refusal", "Reply refused"],
	["unsaved refusal", "Rig couldn't save the refusal."],
	["lost reply", "Delivery uncertain"],
	["accepted", null],
]) {
	test(`Reply clears before a steer returns and handles ${outcome}`, async (t) => {
		const chat = await busyConversation(t);
		const { win, d, field, daemon } = chat;
		const id = await askPerson(chat, "Which path?");
		const sibling = await askPerson(chat, "Other choice?");
		const other = await openQuestions(chat);
		const db = fixtureDatabase(d.database);
		t.after(() => db.close());
		if (outcome === "unsaved refusal")
			db.exec(
				"CREATE TRIGGER full BEFORE UPDATE OF evidence ON attempt BEGIN SELECT RAISE(ABORT,'full'); END",
			);
		await question(win, id).getByRole("button", { name: "Reply" }).click();
		await expect(question(other, id)).toBeVisible();
		let finish;
		daemon.steer = (args, ok, refuse, drop) => {
			assert.equal(args.input[0].text, "The northern pass");
			finish =
				outcome === "accepted"
					? () => ok({})
					: outcome === "lost reply"
						? drop
						: refuse;
		};
		await field.fill("The northern pass");
		await win.getByRole("button", { name: "Send now", exact: true }).click();
		await expect.poll(() => !!finish).toBe(true);
		await expect(question(other, id)).toHaveCount(0);
		await expect(other.locator(".db-toggle")).toHaveText("For you 1");
		await expect(question(other, sibling)).toBeVisible();
		finish();
		if (reason) {
			await expect(question(other, id)).toContainText(reason);
			await expect(other.locator(".db-toggle")).toHaveText("For you 2");
		} else {
			await expect
				.poll(
					() =>
						db
							.prepare("SELECT confirmed FROM mail_status WHERE reply_to=?")
							.get(id)?.confirmed,
				)
				.toBe(1);
			await expect(question(other, id)).toHaveCount(0);
		}
		await expect(win.locator(".outgoing")).toContainText("The northern pass");
		assert.equal(
			daemon.calls.filter((c) => c.method === "turn/steer").length,
			1,
		);
		await d.close();
	});
}

test("an opposite-window Done prevents a stale Reply and keeps the draft until Cancel reply", async (t) => {
	const chat = await busyConversation(t);
	const { win, d, field } = chat;
	const id = await askPerson(chat, "Check the bridge?");
	const other = await openQuestions(chat);
	await question(win, id).getByRole("button", { name: "Reply" }).click();
	await expect(field).toBeFocused();
	await question(other, id).getByRole("button", { name: "Done" }).click();
	await expect(question(other, id)).toHaveCount(0);
	const words = "Leave this with me.";
	await field.fill(words);
	await win.getByRole("button", { name: "Queue message", exact: true }).click();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	await expect
		.poll(
			() =>
				db.prepare("SELECT reply_to FROM draft WHERE text=?").get(words)
					?.reply_to,
		)
		.toBe(id);
	await expect(win.locator(".write-box")).toContainText("already handled");
	await expect(field).toHaveValue(words);
	await win.getByRole("button", { name: "Cancel reply" }).click();
	await expect
		.poll(
			() =>
				db.prepare("SELECT reply_to FROM draft WHERE text=?").get(words)
					?.reply_to,
		)
		.toBe(null);
	await expect(field).toHaveValue(words);
	await expect(win.locator(".write-box")).not.toContainText("already handled");
	assert.equal(
		db
			.prepare("SELECT count(*) AS count FROM team_mail WHERE sender IS NULL")
			.get().count,
		0,
	);
	await d.close();
});

test("a restored reply keeps the question and only a generated preview hides the envelope", async (t) => {
	const chat = await busyConversation(t);
	const { win, d, field, end, daemon } = chat;
	const id = await askPerson(chat, "Back up?");
	await win
		.getByRole("button", { name: "Conversations", exact: true })
		.first()
		.click();
	await question(win, id).getByRole("button", { name: "Reply" }).click();
	await expect(win.locator(".here .reply-target")).toContainText("Back up?");
	await field.fill("After restart");
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	chat.start();
	const w = await d.launch();
	await expect(w.getByRole("tab")).toHaveCount(1);
	await reopenTab(w);
	await expect(w.locator(".here .reply-target")).toContainText("Back up?");
	const restored = w.getByRole("textbox", { name: "Message" });
	await expect(restored).toHaveValue("After restart");

	await w.getByRole("button", { name: "Queue message", exact: true }).click();
	await expect(w.locator(".remove-queued")).toBeEnabled();
	await restored.fill("Measure the height too");

	await w.getByRole("button", { name: "Queue message", exact: true }).click();
	await expect(w.locator(".remove-queued")).toHaveCount(2);
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	const [thread] = daemon.threads.values();
	let delivery;
	daemon.add = (p, reply) => {
		delivery = assignmentTurn(p.clientUserMessageId, p.input[0].text);
		thread.turns.push({ ...delivery, status: "inProgress", completedAt: null });
		thread.status = { type: "active", activeFlags: [] };
		reply({ queuedSubmission: { ...p, id: "saved-words" } });
		daemon.changed(thread);
	};
	end();
	await expect(w.locator(".read-delivery .letter-words")).toHaveText([
		"After restart",
		"Measure the height too",
	]);
	const preview = () => db.prepare("SELECT turn,line FROM see").get();
	await expect.poll(() => preview().turn).toBe(delivery.id);
	assert.equal(preview().line, null);
	const native = assignmentTurn(
		crypto.randomUUID(),
		delivery.items[0].content[0].text,
	);
	thread.turns.splice(-1, 1, delivery, {
		...native,
		status: "inProgress",
		completedAt: null,
	});
	daemon.changed(thread);
	await expect.poll(() => preview().line).toContain("From Mathieu");
	await d.close();
});

for (const late of [
	"original queued",
	"delete reply lost",
	"original read",
	"retry read",
]) {
	test(`Reply follows late evidence after a lost receipt and a retry: ${late}`, async (t) => {
		const chat = await busyConversation(t);
		const { d, win, daemon, later, end } = chat;
		const id = await askPerson(chat, "Which route?");
		const other = await openQuestions(chat);
		await question(win, id).getByRole("button", { name: "Reply" }).click();
		await later("Via the harbour");
		await later("Return over the hill");
		const [thread] = daemon.threads.values();
		const entries = [];
		daemon.add = (params, reply, drop) => {
			const entry = { ...params, id: String(entries.length + 1) };
			entries.push(entry);
			if (entries.length === 1) return drop();
			daemon.queue = [entry];
			reply({ queuedSubmission: entry });
		};
		end();
		await expect.poll(() => entries.length).toBe(1);
		await expect(question(other, id)).toContainText("Delivery uncertain");
		daemon.changed(thread);
		await win.getByRole("button", { name: "Send again" }).click();
		await win.getByRole("button", { name: "Send anyway" }).click();
		await expect.poll(() => entries.length).toBe(2);
		await expect(question(other, id)).toHaveCount(0);
		if (late !== "retry read") {
			daemon.queue = entries.slice();
			daemon.changed(thread);
			const remove = win.locator(".outgoing .remove-queued");
			await expect(remove).toHaveCount(2);
			await remove.last().click();
			await expect(remove).toHaveCount(1);
			assert.equal(daemon.queue[0].id, "1");
			const db = fixtureDatabase(d.database);
			t.after(() => db.close());
			await expect
				.poll(
					() =>
						db
							.prepare("SELECT delivery FROM mail_status WHERE reply_to=?")
							.get(id)?.delivery,
				)
				.toBe("queued");
			await expect(question(other, id)).toHaveCount(0);
			if (late === "original queued" || late === "delete reply lost") {
				daemon.loseDelete = late === "delete reply lost";
				await remove.click();
				await expect(question(other, id)).toContainText(
					daemon.loseDelete ? "Delivery uncertain" : "Reply removed",
				);
			}
		}
		if (late !== "original queued") {
			await chat.field.fill("My next draft");
			daemon.queue = [];
			const delivered = late === "retry read" ? entries[1] : entries[0];
			thread.turns.push(
				assignmentTurn(delivered.clientUserMessageId, delivered.input[0].text),
			);
			daemon.changed(thread);
			const words = ["Via the harbour", "Return over the hill"];
			await expect(win.locator(".outgoing")).toHaveCount(0);
			await expect(win.locator(".read-delivery .letter-words")).toHaveText(
				words,
			);
			if (late === "retry read") {
				// Losing a later scan of the original cannot undo the retry's read.
				const db = fixtureDatabase(d.database);
				t.after(() => db.close());
				daemon.holdProof = true;
				daemon.changed(thread);
				await expect
					.poll(
						() =>
							db
								.prepare("SELECT diagnostic FROM attempt WHERE client=?")
								.get(entries[0].clientUserMessageId)?.diagnostic,
						{ timeout: 9000 },
					)
					.toContain("Timed out");
			}
			await win
				.getByRole("button", { name: "Conversations", exact: true })
				.first()
				.click();
			await win.locator(".db-name a").first().click();
			await expect(win.locator(".read-delivery .letter-words")).toHaveText(
				words,
			);
			await expect(chat.field).toHaveValue("My next draft");
			await expect(question(other, id)).toHaveCount(0);
		}
		assert.equal(entries.length, 2);
		await d.close();
	});
}

test("a late receipt turns an earlier Rig disclosure into the original cards in place", async (t) => {
	const { d, win, daemon, later, end } = await busyConversation(t);
	await later("Keep the budget");
	await later("Also measure shadows");
	const [thread] = daemon.threads.values();
	let merged;
	daemon.add = (p, reply) => {
		merged = assignmentTurn(p.clientUserMessageId, p.input[0].text);
		daemon.queue = [{ ...p, id: "combined" }];
		reply({ queuedSubmission: daemon.queue[0] });
	};
	end();
	const pending = win.locator(".outgoing[data-attempt]");
	await expect(pending).toContainText("Queued");
	// The queue entry is consumed after the submission lane has returned.
	daemon.queue = [];
	daemon.holdProof = true;
	const trailing = Array.from({ length: 12 }, (_, i) =>
		assignmentTurn(crypto.randomUUID(), `After delivery ${i}`),
	);
	thread.turns.push(merged, ...trailing);
	daemon.changed(thread);
	await expect(
		win.getByText("After delivery 11", { exact: true }),
	).toBeVisible();
	// The reader keeps the original turn loaded, now on the previous page.
	await expect(win.getByText("Work in progress", { exact: true })).toHaveCount(
		1,
	);
	const item = win.locator(".read-delivery:not(.outgoing .read-delivery)");
	await expect(item.locator("summary")).toHaveText("Rig delivery");
	const words = ["Keep the budget", "Also measure shadows"];
	await expect(pending.locator(".letter-words")).toHaveText(words);
	await expect(item.locator("pre")).toBeHidden();
	await expect(pending).toContainText("Timed out", { timeout: 9000 });
	await expect(pending.locator(".letter-words")).toHaveText(words);
	daemon.holdProof = false;
	daemon.changed(thread);
	await expect(item.locator(".letter-words")).toHaveText(words);
	await expect(win.locator(".outgoing")).toHaveCount(0);
	await expect(item.locator("pre")).toBeHidden();
	await item.locator("summary").click();
	await expect(item.locator("pre")).toContainText("From Mathieu");
	await d.close();
});

test("one double click closes one personal message, and both windows show the other", async (t) => {
	const chat = await busyConversation(t);
	const { d, win } = chat;
	for (const text of ["Choice A", "Choice B"]) await askPerson(chat, text);
	const other = await openQuestions(chat);
	const done = win
		.locator(".letter")
		.getByRole("button", { name: "Done", exact: true });
	await expect(done).toHaveCount(2);
	const rect = await done.first().boundingBox();
	await win.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
	await expect(done).toHaveCount(1);
	assert.deepEqual(await done.boundingBox(), rect);
	await win.mouse.down({ clickCount: 2 });
	await win.mouse.up({ clickCount: 2 });
	for (const w of [win, other]) {
		await expect(w.locator(".pilot-choice.letter")).toContainText("Choice B");
		await expect(w.locator(".rail-space em")).toContainText("1");
	}
	await done.press("Enter");
	for (const w of [win, other])
		await expect(w.locator(".pilot-choice.letter")).toHaveCount(0);
	await d.close();
});

test("One activity sweep still takes three observer reads per chat at 100 chats", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	const db = seedTree(t, d.profile, d.database, []);
	await stopTrial(d.profile, "SIGKILL");
	const root = join(d.home, ".codex");
	const insert = db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,?,'codex',?,?,'Local')",
	);
	for (let i = 0; i < 100; i++) {
		const id = crypto.randomUUID(),
			rig = crypto.randomUUID(),
			cwd = join(d.profile, "conversations", rig);
		mkdirSync(cwd, { recursive: true });
		const path = join(
			root,
			"sessions",
			`rollout-2026-01-02T03-04-05-${id}.jsonl`,
		);
		writeFileSync(path, "{}");
		daemon.threads.set(id, {
			id,
			sessionId: id,
			cwd,
			path,
			ephemeral: false,
			status: { type: "idle" },
			turns: [assignmentTurn(crypto.randomUUID(), "Done")],
		});
		insert.run(rig, `conversations/${rig}`, root, id);
	}
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	await d.launch();
	await expect
		.poll(
			() =>
				db.prepare("SELECT count(*) AS n FROM see WHERE activity=15").get().n,
		)
		.toBe(100);
	const reads = daemon.calls.filter(
		(c) => c.observer && c.method.startsWith("thread/"),
	);
	assert.equal(reads.length, 300);
	for (const id of daemon.threads.keys()) {
		assert.deepEqual(
			reads.filter((c) => c.params.threadId === id).map((c) => c.method),
			["thread/read", "thread/goal/get", "thread/turns/list"],
		);
	}
	await d.close();
});

test("A quiet working chat stays put and clears its mark on activity within the same turn", async (t) => {
	const { win, daemon, d } = await busyConversation(t);
	const [thread] = daemon.threads.values();
	const now = Math.floor(Date.now() / 1000);
	thread.turns[0].startedAt = now - 7200;
	thread.updatedAt = now - 2050;
	daemon.changed(thread);
	await expect(win.locator(".chat .quiet-time")).toHaveText(
		"No activity for 34 min",
	);
	await win.getByRole("button", { name: "Conversations", exact: true }).click();
	const row = win.locator(".db-row[data-id='1']");
	await expect(row).toHaveAttribute("data-section", "Working");
	await expect(row).toContainText("No activity for 34 min");
	await d.shot("quiet");
	await d.resize(560, 360);
	await d.shot("quiet-small");
	thread.updatedAt = now;
	daemon.changed(thread);
	await expect(row.locator(".quiet-time")).toHaveCount(0);
	await expect(row).toHaveAttribute("data-section", "Working");
	await d.close();
});
for (const width of [760, 1120])
	test(`A long pilot and nested worker share one card and keep separate replies at ${width}`, async (t) => {
		const d = desktop(t);
		const daemon = await sharedDaemon(t, d.home);
		let win = await d.launch();
		await d.create();
		await d.title().fill("Live pages");
		for (let i = 0; i < 4; i++) await seedChat(win);
		await d.close();
		await stopTrial(d.profile);
		const db = fixtureDatabase(d.database);
		db.exec("UPDATE conversations SET pilot=number-1 WHERE number IN (2,3)");
		db.close();
		const [pilot, , worker] = daemon.threads.values();
		pilot.turns = [
			{
				...assignmentTurn(crypto.randomUUID(), "Check the sequence"),
				completedAt: Math.floor(Date.now() / 1000),
				items: Array.from({ length: 150 }, (_, i) => ({
					type: "agentMessage",
					text: `Checking step ${i}`,
				})),
			},
		];
		fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
		win = await reopenTab(await d.launch(), 0);
		await (await d.native(win)).evaluate(
			(w, width) => w.setSize(width, 760),
			width,
		);
		const list = win.locator(".here");
		const member = (n) =>
			list
				.getByRole("group", { name: `Codex #${n}`, exact: true })
				.locator(".session-open");
		const tree = list.getByRole("group", { name: "Team", exact: true });
		await expect(tree.locator(".session-open")).toHaveCount(3);
		await expect(list.locator(".conversation-item")).toHaveCount(2);
		await member(1).click();
		const log = list.locator(".read-log");
		await expect(log).toContainText("Checking step 149");
		const draft = list.getByRole("textbox", { name: "Message" });
		const later = list.getByRole("button", { name: "Queue", exact: true });
		await draft.fill("For the pilot");
		const top = (await tree.boundingBox()).y;
		const rail = await tree.boundingBox();
		const chat = await list.locator(".chat").boundingBox();
		assert.ok(rail.x >= chat.x + chat.width - 1);
		assert.ok(
			rail.y < chat.y && rail.y + rail.height >= chat.y + chat.height - 1,
		);
		const marker = log.getByText("Checking step 136", { exact: true });
		await marker.evaluate((el) => {
			const box = el.closest(".read-log");
			box.scrollTop +=
				el.getBoundingClientRect().top - box.getBoundingClientRect().top;
			box.dispatchEvent(new Event("scroll"));
		});
		const offset = () =>
			marker.evaluate(
				(el) =>
					el.getBoundingClientRect().top -
					el.closest(".read-log").getBoundingClientRect().top,
			);
		await expect.poll(offset).toBeCloseTo(0, 0);
		await d.shot("pilot");
		await member(3).press("Enter");
		await expect(member(3)).toBeFocused();
		await expect(tree.locator("[aria-current=true]")).toContainText("#3");
		await expect(draft).toBeEditable();
		await expect(draft).toHaveValue("");
		await draft.fill("For the worker");
		await d.shot("worker");
		assert.equal((await tree.boundingBox()).y, top);
		const sent = [];
		daemon.add = (p, reply) => {
			sent.push([p.threadId, p.input[0].text]);
			reply({ queuedSubmission: { ...p, id: crypto.randomUUID() } });
		};
		await later.click();
		await expect.poll(() => sent).toEqual([[worker.id, "For the worker"]]);
		await member(1).click();
		await expect(draft).toHaveValue("For the pilot");
		await expect.poll(offset).toBeCloseTo(0, 0);
		await later.click();
		await expect
			.poll(() => sent)
			.toEqual([
				[worker.id, "For the worker"],
				[pilot.id, "For the pilot"],
			]);
		assert.ok(!daemon.calls.some((c) => c.method === "turn/steer"));
		await d.close();
	});

test("changing Codex effort during a turn updates the next turn only", async (t) => {
	const { d, win, daemon, end } = await busyConversation(t);
	const panel = win.locator(".chat .model-options");
	const effort = panel.getByLabel("Reasoning effort");
	await effort.selectOption("high");
	await expect(panel).toContainText("Next turn");
	await expect(effort).toHaveValue("high");
	const [thread] = daemon.threads.values();
	assert.deepEqual(
		daemon.calls
			.filter((c) => c.method === "thread/settings/update")
			.map((c) => c.params),
		[{ threadId: thread.id, model: "gpt-test", effort: "high" }],
	);
	await expect(
		win.getByRole("button", { name: "Stop reply", exact: true }),
	).toBeVisible();
	end();
	await expect(panel).not.toContainText("Next turn");
	await expect(effort).toHaveValue("high");
	await d.close();
});

test("the chat shows its own effort and refreshes when Rig regains focus", async (t) => {
	const { d, win, daemon } = await busyConversation(t, "high");
	const [thread] = daemon.threads.values();
	const panel = win.locator(".chat .model-options");
	const effort = panel.getByLabel("Reasoning effort");
	await expect(panel).toContainText("Effort not reported");
	await expect(panel).not.toContainText("Configured");
	await expect(effort).toHaveValue("");
	thread.reasoningEffort = "medium";
	await win.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(effort).toHaveValue("medium");
	await d.close();
});

test("a slow steer never reports failure before its receipt", async (t) => {
	const { win, field, d, daemon, end } = await busyConversation(t);
	let finish;
	daemon.steer = (_, ok) => {
		finish = () => ok({});
	};
	await field.fill("Keep the same layout");
	await win.evaluate(() => {
		window.flash = new Set();
		new MutationObserver(() => {
			for (const line of document.body.textContent.split("\n"))
				if (
					/fail|not sent|unavailable|could not|couldn.t|unconfirmed|may not have arrived/i.test(
						line,
					)
				)
					window.flash.add(line);
		}).observe(document.body, {
			subtree: true,
			childList: true,
			characterData: true,
		});
	});
	await field.press("Control+Enter");
	await expect.poll(() => !!finish).toBe(true);
	await expect(win.locator(".outgoing")).toContainText("Sending");
	finish();
	await expect(win.locator(".outgoing")).toContainText("Checking");
	const [thread] = daemon.threads.values();
	const scans = () =>
		daemon.calls.filter((c) => c.method === "thread/items/list").length;
	const before = scans();
	daemon.changed(thread);
	await expect.poll(scans).toBeGreaterThan(before);
	await expect(
		win.getByRole("button", { name: "Stop reply", exact: true }),
	).toBeEnabled();
	assert.deepEqual(await win.evaluate(() => [...window.flash]), []);
	end();
	await expect(win.locator(".outgoing")).toContainText(
		"This may not have arrived",
	);
	await d.close();
});

test("Running tools replace the typing dots without disturbing the draft", async (t) => {
	const { win, field, d, daemon } = await busyConversation(t);
	const [thread] = daemon.threads.values();
	const dots = win.locator(".turn-status .reply-dots");
	await expect(dots).toBeVisible();
	await field.fill("Keep this follow-up");
	const command = {
		type: "commandExecution",
		command: "npm test",
		commandActions: [],
		cwd: thread.cwd,
		status: "inProgress",
	};
	thread.turns[0].items.push(command);
	const event = {
		threadId: thread.id,
		turnId: thread.turns[0].id,
		item: command,
	};
	daemon.notify("item/started", event);
	await expect(win.locator(".turn-status .reply-tool")).toHaveText(
		command.command,
	);
	await expect(dots).toHaveCount(0);
	command.status = "completed";
	daemon.notify("item/completed", event);
	await expect(dots).toBeVisible();
	await expect(field).toHaveValue("Keep this follow-up");
	await d.close();
});

test("Enter queues, promotion steers once and keeps a new draft", async (t) => {
	const { win, field, d, daemon, end } = await busyConversation(t);
	const [thread] = daemon.threads.values();
	thread.turns[0].startedAt = Math.floor(Date.now() / 1000) - 75;
	daemon.changed(thread);
	await expect(win.locator(".turn-status time")).toContainText("1m");
	daemon.notify("thread/tokenUsage/updated", {
		threadId: thread.id,
		tokenUsage: { modelContextWindow: 100000, last: { totalTokens: 24000 } },
	});
	await expect(win.locator(".turn-status")).toContainText(
		"is composing a reply",
	);
	await win.getByRole("button", { name: "76% context left" }).click();
	await expect(win.locator(".context-detail")).toBeInViewport();
	await win.keyboard.press("Escape");
	await field.fill("The first follow-up");
	await field.press("Enter");
	const queued = win.locator(".outgoing");
	await expect(queued).toContainText("Queued");
	await field.fill("Keep my draft");
	await d.shot("chat-queue");
	daemon.steer = (_, ok) => ok({});
	await queued.getByRole("button", { name: "Send now" }).click();
	await expect(queued).toContainText("Checking");
	await expect(field).toHaveValue("Keep my draft");
	end();
	await expect(
		win.getByRole("button", { name: "Send", exact: true }),
	).toBeVisible();
	assert.deepEqual(
		daemon.calls
			.filter((c) => ["turn/steer", "thread/queue/add"].includes(c.method))
			.map((c) => c.params.input[0].text),
		["The first follow-up"],
	);
	await d.close();
});

function queueAgentNotes(d, notes) {
	const db = fixtureDatabase(d.database);
	const { number } = db.prepare("SELECT number FROM conversations").get();
	const sender = db
		.prepare(
			"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local') RETURNING number",
		)
		.get(crypto.randomUUID(), crypto.randomUUID()).number;
	for (const words of notes)
		db.prepare(
			"INSERT INTO team_mail(request,sender,recipient,created,why,words) VALUES(?,?,?,?,'Route',?)",
		).run(crypto.randomUUID(), sender, number, Date.now(), words);
	db.close();
	return sender;
}

for (const stopped of [false, true])
	test(`Send now delivers one agent mail while ${stopped ? "stopped" : "running"}`, async (t) => {
		const { win, field, d, daemon, end, later } = await busyConversation(t);
		const sender = queueAgentNotes(d, ["First note", "Second note"]);
		if (stopped) {
			end({ status: "interrupted" });
			await expect(
				win.getByText("Reply stopped", { exact: true }),
			).toBeVisible();
		}
		if (!stopped) await later("Keep queued");
		await field.fill("My draft");
		const card = win.locator(".letter").filter({ hasText: "Second note" });
		await expect(card).toBeVisible();
		await d.shot(`peer-queue-${stopped}`);
		const send = card.getByRole("button", { name: "Send now" });
		await expect(send).toBeEnabled();
		if (stopped) await expect(card).toContainText("Conversation stopped");
		daemon.start = (p, reply) => {
			const thread = daemon.threads.get(p.threadId);
			const turn = assignmentTurn(p.clientUserMessageId, p.input[0].text);
			turn.status = "inProgress";
			turn.completedAt = null;
			thread.status = { type: "active", activeFlags: [] };
			thread.turns.push(turn);
			reply({ turn });
			daemon.changed(thread);
		};
		daemon.steer = (_, ok) => ok({});
		await send.click();
		const calls = () =>
			daemon.calls.filter(
				(c) => c.method === (stopped ? "turn/start" : "turn/steer"),
			);
		await expect.poll(() => calls().length).toBe(1);
		const text = calls()[0].params.input[0].text;
		assert.ok(text.includes(`From rig:conversation/${sender} ·`));
		assert.ok(text.includes("Route\nSecond note"));
		assert.doesNotMatch(text, /First note|Keep queued/);
		await expect(field).toHaveValue("My draft");
		await expect(win.locator(".read-delivery .letter-words")).toHaveText(
			"Second note",
		);
		await expect(
			win
				.locator(".letter")
				.filter({ hasText: "First note" })
				.getByRole("button", { name: "Send now" }),
		).toBeVisible();
		if (!stopped)
			await expect(win.locator(".queued-followups")).toContainText(
				"Keep queued",
			);
		await expect(send).toHaveCount(0);
		await d.close();
	});

for (const stop of [true, false])
	test(`automatic follow-up after ${stop ? "interrupt" : "tool completion"}`, async (t) => {
		const { d, win, field, daemon, later, end } = await busyConversation(t);
		const [thread] = daemon.threads.values();
		const turn = thread.turns[0];
		const tool = {
			id: "tool",
			type: "commandExecution",
			command: "date",
			status: "inProgress",
			commandActions: [],
			cwd: thread.cwd,
		};
		turn.items.push(tool);
		const event = { threadId: thread.id, turnId: turn.id, item: tool };
		daemon.notify("item/started", event);
		const sends = [];
		daemon.steer = (p, ok) => {
			sends.push(["steer", p]);
			ok({});
		};
		daemon.start = (p, ok) => {
			sends.push(["start", p]);
			const next = assignmentTurn(p.clientUserMessageId, p.input[0].text);
			thread.turns.push(next);
			ok({ turn: next });
			daemon.changed(thread);
		};
		await win.evaluate(() => window.pages.pauseWakes(false));
		const sender = queueAgentNotes(d, ["Check the route"]);
		await later("Check this first");
		await expect(win.locator(".letter-words")).toHaveText("Check the route");
		await field.fill("Still drafting");
		await d.shot("waiting-for-tool");
		assert.equal(sends.length, 0);
		if (stop) end({ status: "interrupted" });
		else {
			const parallel = { ...tool, id: "parallel" };
			turn.items.push(parallel);
			daemon.notify("item/started", { ...event, item: parallel });
			tool.status = "completed";
			daemon.notify("item/completed", event);
			await expect
				.poll(() =>
					daemon.calls.some(
						(c) =>
							c.method === "thread/items/list" &&
							c.params.turnId === turn.id &&
							c.params.deferOutput?.commandExecution &&
							c.params.deferOutput?.mcpToolCall,
					),
				)
				.toBe(true);
			assert.equal(sends.length, 0);
			parallel.status = "completed";
			daemon.notify("item/completed", { ...event, item: parallel });
		}
		await expect.poll(() => sends.length, { timeout: 3500 }).toBe(1);
		const [[method, p]] = sends;
		assert.equal(method, stop ? "start" : "steer");
		if (!stop) assert.equal(p.expectedTurnId, turn.id);
		assert.ok(p.input[0].text.includes("Check this first"));
		assert.ok(p.input[0].text.includes(`From rig:conversation/${sender} ·`));
		assert.ok(p.input[0].text.includes("Route\nCheck the route"));
		await expect(field).toHaveValue("Still drafting");
		await expect(win.locator(".queued-followups")).toHaveCount(0);
		await d.close();
	});

test("Rejected tool checks cannot loop on dashboard changes or lose the queue", async (t) => {
	const { win, d, daemon, later, end } = await busyConversation(t);
	const [thread] = daemon.threads.values();
	const turn = thread.turns[0];
	let checks = 0;
	daemon.rejectItems = (p) => {
		if (
			p.turnId !== turn.id ||
			!p.deferOutput ||
			p.limit !== 100 ||
			p.sortDirection !== "desc"
		)
			return false;
		checks++;
		return true;
	};
	await win.evaluate(() => window.pages.pauseWakes(false));
	await later("Keep this safe");
	daemon.notify("item/completed", {
		threadId: thread.id,
		turnId: turn.id,
		item: { id: "tool", type: "commandExecution", status: "completed" },
	});
	await expect.poll(() => checks).toBeGreaterThan(0);
	for (const paused of [false, true, false, true])
		await win.evaluate((p) => window.pages.pauseWakes(p), paused);
	await expect(win.locator(".queued-followups")).toContainText(
		"Keep this safe",
	);
	daemon.add = (p, reply) => reply({ queuedSubmission: { ...p, id: "idle" } });
	end();
	await expect(win.locator(".queued-followups")).toHaveCount(0);
	assert.equal(checks, 1);
	assert.equal(
		daemon.calls.filter((c) => c.method === "thread/queue/add").length,
		1,
	);
	await d.close();
});
