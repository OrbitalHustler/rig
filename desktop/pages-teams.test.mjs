import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	existsSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { createServer as socketServer } from "node:net";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import {
	activePair,
	assignmentTurn,
	busyConversation,
	confirmDelete,
	coreFixture,
	desktop,
	dispatchFixture,
	fixtureDatabase,
	nameConversations,
	nextTurn,
	plannedFolder,
	reopenTab,
	seedChat,
	seedTree,
	sharedDaemon,
} from "./fixture-pages.mjs";

test("a send held on stdin cannot speak for a successor turn", async (t) => {
	const { d, actor, latest } = await activePair(t);
	const args = [
		"send",
		"user",
		"--why",
		"Ready",
		"--request-id",
		crypto.randomUUID(),
		"--profile",
		d.profile,
	];
	let input;
	const pending = d.invoke(args, actor, (stream) => {
		input = stream;
		stream.write("hello");
	});
	// The command is asleep reading the rest of its input, before any RPC.
	await expect
		.poll(() => readFileSync(`/proc/${d.pid}/status`, "utf8"))
		.toMatch(/^State:\s+S/m);
	await nextTurn(d, actor, latest);
	input.end();
	const result = await pending;
	assert.equal(result.code, 1, JSON.stringify(result));
	assert.match(result.error, /original running Codex turn/);
	assert.deepEqual(await d.invoke(args, actor), result);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		0,
	);
});

test("a stale read delayed at the daemon leaves the next turn's mail unread", async (t) => {
	const { d, actor, worker, latest } = await activePair(t);
	const profile = ["--profile", d.profile];
	d.daemon.holdStatus = true;
	const stale = d.invoke(["read", ...profile], actor);
	await expect.poll(() => !!d.daemon.status).toBe(true);
	d.daemon.holdStatus = false;
	await nextTurn(d, actor, latest);
	const note = await d.invoke(
		[
			"send",
			"1",
			"--why",
			"Ready",
			"--request-id",
			crypto.randomUUID(),
			...profile,
		],
		worker,
	);
	assert.equal(note.delivery, "waiting", JSON.stringify(note));
	d.daemon.status();
	assert.equal((await stale).code, 1);
	const fresh = () => d.invoke(["read", ...profile], actor);
	assert.equal((await fresh()).notice.messages[0].requestId, note.requestId);
	assert.equal((await fresh()).notice, undefined);
});

test("waiting during a worker refresh sleeps on the observation and replays one decision", async (t) => {
	const { d, actor, worker } = await activePair(t);
	const { daemon } = d;
	daemon.holdSee = true;
	daemon.changed(worker);
	await expect.poll(() => !!daemon.releaseSee).toBe(true);
	const args = [
		"wait",
		"2",
		"--request-id",
		crypto.randomUUID(),
		"--profile",
		d.profile,
	];
	const reads = () =>
		daemon.calls.filter(
			(c) =>
				c.method === "thread/turns/list" &&
				!c.observer &&
				c.params.threadId === actor.id,
		).length;
	const before = reads();
	const waiting = d.invoke(args, actor);
	await expect.poll(reads).toBeGreaterThan(before);
	daemon.holdSee = false;
	daemon.releaseSee();
	const answer = await waiting;
	assert.equal(answer.waiting, true, JSON.stringify(answer));
	assert.deepEqual(await d.invoke(args, actor), answer);
});

for (const restart of [false, true])
	test(`a read assignment ahead of the listener settles after ${restart ? "a revert and restart" : "the fresh observation"}`, async (t) => {
		const { d, actor, worker, core } = await activePair(t, { idle: true });
		const profile = ["--profile", d.profile];
		const { daemon } = d;
		let issue;
		daemon.add = (p, reply) => {
			issue = () => reply({ queuedSubmission: { ...p, id: "started" } });
			// The matching item appears after the listener read an empty worker.
			daemon.beforeItems = () => {
				daemon.holdSee = true;
				worker.turns = [assignmentTurn(p.clientUserMessageId, p.input[0].text)];
			};
		};
		const sent = await d.invoke(
			[
				"send",
				"2",
				"--request-id",
				crypto.randomUUID(),
				"--why",
				"Assignment",
				...profile,
			],
			actor,
		);
		assert.equal(sent.delivery, "waiting");
		await expect.poll(() => !!issue).toBe(true);
		const wait = await d.invoke(["wait", "2", ...profile], actor);
		assert.equal(wait.waiting, true);
		issue();
		const { db } = core;
		const status = () =>
			db.prepare("SELECT delivery FROM mail_status").get().delivery;
		await expect.poll(status).toBe("queued");
		daemon.changed(worker);
		await expect.poll(status).toBe("read");
		const notice = () =>
			db.prepare("SELECT notice FROM team_wait WHERE caller=1").get()?.notice;
		await expect.poll(() => !!daemon.releaseSee).toBe(true);
		assert.equal(notice(), null);
		daemon.holdSee = false;
		daemon.beforeItems = undefined;
		if (restart) {
			await core.stopCore();
			worker.turns = [];
			await core.startCore();
			await expect
				.poll(notice)
				.toContain("No worker can make further progress");
		} else {
			daemon.releaseSee();
			await expect.poll(notice).not.toBeNull();
			const news = await d.invoke(["read", ...profile], actor);
			assert.equal(news.notice.results[0].subject, 2, JSON.stringify(news));
		}
		assert.equal(status(), "read");
		assert.equal(
			daemon.calls.filter((c) => c.method === "thread/queue/add").length,
			1,
		);
	});

test("an uncertain assignment ends the wait and a later exact match updates the receipt once", async (t) => {
	const { d, actor, worker } = await activePair(t, { idle: true });
	const profile = ["--profile", d.profile];
	let lose;
	const attempts = [];
	d.daemon.add = (p, _, drop) => {
		attempts.push(p);
		lose = drop;
	};
	const note = await d.invoke(
		[
			"send",
			"2",
			"--request-id",
			crypto.randomUUID(),
			"--why",
			"Get started",
			...profile,
		],
		actor,
	);
	assert.equal(note.delivery, "waiting");
	await expect.poll(() => !!lose).toBe(true);
	const wait = await d.invoke(["wait", "2", ...profile], actor);
	assert.equal(wait.waiting, true);
	lose();
	await expect
		.poll(() =>
			d.inspect(
				(db) =>
					db.prepare("SELECT notice FROM team_wait WHERE caller=1").get()
						?.notice,
			),
		)
		.toContain("No worker can make further progress");
	const read = () => d.invoke(["read", ...profile], actor);
	const news = await read();
	assert.equal(news.sent[0].delivery, "unknown");
	assert.match(news.notice.reason, /No worker/);
	const p = attempts[0];
	worker.turns = [assignmentTurn(p.clientUserMessageId, p.input[0].text)];
	d.daemon.changed(worker);
	await expect.poll(async () => (await read()).sent[0].delivery).toBe("read");
	assert.equal(attempts.length, 1);
});

test("an attributed send needs a live caller and a reason, then replays the original destination", async (t) => {
	const d = await dispatchFixture(t);
	const a = await d.create(),
		b = await d.create();
	const actor = d.daemon.threads.get(a.threadId);
	const task = {
		...assignmentTurn(crypto.randomUUID(), "Check both sizes"),
		id: "01951395-4217-7000-8000-0123456789ab",
		status: "inProgress",
		completedAt: null,
	};
	actor.turns = [task];
	actor.status = { type: "active", activeFlags: [] };
	const service = coreFixture(t, d);
	await service.startCore();
	const key = crypto.randomUUID();
	const post = ["send", "user", "--request-id", key, "--profile", d.profile];
	const args = [...post, "--why", "Choose a size"];
	assert.equal((await d.invoke(args)).code, 1);
	assert.equal((await d.invoke(post, actor)).code, 1);
	assert.equal(
		(await d.invoke([...post, "--why", "Not\none line"], actor)).code,
		1,
	);
	const shell = await d.invoke(
		["send", b.id, "--profile", d.profile, "--client-id", crypto.randomUUID()],
		actor,
	);
	assert.equal(shell.code, 1);
	assert.match(shell.error, /--why/);
	const first = await d.invoke(args, actor);
	assert.deepEqual(first, {
		code: 0,
		accepted: true,
		recipient: "user",
		requestId: key,
		delivery: "waiting",
	});
	const news = await d.invoke(["read", "--profile", d.profile], actor);
	assert.equal(news.sent[0].requestId, key);
	assert.equal(news.sent[0].delivery, "waiting");
	assert.equal(
		(await d.invoke([...post, "--why", "Other purpose"], actor)).code,
		1,
	);
	actor.turns = [{ ...task, status: "completed", completedAt: 15 }];
	actor.status = { type: "idle" };
	d.daemon.changed(actor);
	assert.deepEqual(await d.invoke(args, actor), first);
	const fresh = args.map((s) => (s === key ? crypto.randomUUID() : s));
	assert.equal((await d.invoke(fresh, actor)).code, 1);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		1,
	);
	assert.ok(!d.daemon.calls.some((c) => c.method === "thread/queue/add"));
});

test("terminal mail replays the original receipt and refuses a changed target, reason or body", async (t) => {
	const d = await dispatchFixture(t);
	const a = await d.create(),
		b = await d.create();
	const client = crypto.randomUUID();
	const send = (id, ...extra) =>
		d.invoke([
			"send",
			id,
			"--profile",
			d.profile,
			"--client-id",
			client,
			...extra,
		]);
	const adds = [];
	d.daemon.add = (params, reply) => {
		adds.push(params);
		reply({ queuedSubmission: { ...params, id: "first" } });
	};
	await coreFixture(t, d).startCore();
	const [first, second] = await Promise.all([send(a.id), send(a.id, "hello")]);
	assert.equal(first.delivery, "waiting", JSON.stringify(first));
	assert.equal(first.accepted, true);
	assert.equal(first.clientId, client);
	assert.deepEqual(second, first);
	await expect.poll(() => adds.length).toBe(1);
	assert.match(adds[0].input[0].text, /^From Terminal · .+Z\nhello\nRig · /);
	assert.deepEqual(await send("rig:conversation/1"), first);
	assert.equal((await send(b.id)).code, 1);
	assert.equal((await send("1", "other")).code, 1);
	assert.equal((await send("1", "--why", "other")).code, 1);
	assert.equal((await send("1", "--request-id", crypto.randomUUID())).code, 1);
	assert.equal(adds.length, 1);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		1,
	);
});

test("a lost terminal acceptance can be checked and replayed after a Core kill", async (t) => {
	const { d, actor, core } = await activePair(t);
	const clientId = crypto.randomUUID();
	const args = ["send", "1", "--client-id", clientId, "--profile", d.profile];
	let receipt;
	await core.cut(
		"deliver",
		() => {
			receipt = d.invoke(args);
		},
		() =>
			!!core.db
				.prepare("SELECT 1 FROM mail_waiting WHERE request=?")
				.get(clientId),
	);
	const lost = await receipt;
	assert.equal(lost.code, 2, JSON.stringify(lost));
	assert.equal(lost.clientId, clientId);
	await core.startCore();
	const status = () => d.invoke(["status", "1", "--profile", d.profile]);
	assert.deepEqual((await status()).terminalMessages, [
		{ clientId, delivery: "waiting" },
	]);
	const original = await d.invoke(args);
	assert.equal(original.reason, "busy");
	const additions = [];
	d.daemon.add = (params, reply) => {
		additions.push(params);
		reply({ queuedSubmission: { ...params, id: "saved" } });
		actor.turns.push(
			assignmentTurn(params.clientUserMessageId, params.input[0].text),
		);
		d.daemon.changed(actor);
	};
	actor.status = { type: "idle" };
	actor.turns[0].status = "completed";
	actor.turns[0].completedAt = 12;
	d.daemon.changed(actor);
	await expect
		.poll(async () => (await status()).terminalMessages)
		.toEqual([{ clientId, delivery: "read" }]);
	assert.deepEqual(await d.invoke(args), original);
	assert.equal(additions.length, 1);
});

for (const rights of [0, 0o400])
	test(`terminal mail requires write access (${rights})`, async (t) => {
		const d = await dispatchFixture(t);
		const worker = await d.create();
		chmodSync(d.database, rights);
		try {
			const result = await d.invoke([
				"send",
				worker.id,
				"--profile",
				d.profile,
				"--client-id",
				crypto.randomUUID(),
			]);
			assert.equal(result.code, 1, JSON.stringify(result));
		} finally {
			chmodSync(d.database, 0o600);
		}
		assert.equal(
			d.inspect(
				(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
			),
			0,
		);
	});

test("Terminal appears in the chat and obeys Pause wakes alongside personal words", async (t) => {
	const { d, win, daemon, later, end } = await busyConversation(t);
	const { stdout } = await promisify(execFile)(
		resolve("target/debug/rig"),
		[
			"conversation",
			"send",
			"1",
			"--profile",
			d.profile,
			"--client-id",
			crypto.randomUUID(),
			"Look at the time range",
			"--why",
			"Check the trace",
		],
		{ env: { HOME: d.home }, timeout: 5000 },
	);
	assert.equal(JSON.parse(stdout).reason, "wakes are paused");
	const note = win
		.locator(".read-message")
		.filter({ hasText: "Look at the time range" });
	await expect(note.locator(".read-by")).toHaveText("Terminal");
	await expect(note.locator("strong")).toHaveText("Check the trace");
	await expect(note.getByRole("button")).toHaveText(["Send now"]);
	await later("My own message");
	await d.shot("terminal-waiting");
	const submitted = [];
	daemon.add = (p, reply) => {
		submitted.push(p.input[0].text);
		reply({ queuedSubmission: { ...p, id: "personal" } });
	};
	end();
	await expect.poll(() => submitted).toEqual(["My own message"]);
	await expect(note).toBeVisible();
	await d.close();
});

test("historical delegations still open the right conversation and keep its draft", async (t) => {
	const { home, database, launch, create, resize, shot, close } = desktop(t);
	await sharedDaemon(t, home);
	let win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	for (let i = 1; i <= 3; i++) {
		if (i <= 2) await create();
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const db = nameConversations(database, "Reviewer");
	t.after(() => db.close());
	const [other, lead, worker] = db
		.prepare("SELECT rig FROM conversations ORDER BY number")
		.all()
		.map((r) => r.rig);
	const sessions = () => win.locator(".session-open");
	const links = () => win.locator(".delegations");
	const link = db.prepare(
		"INSERT INTO delegations(coordinator,worker,client) VALUES(?,?,?)",
	);
	const client = crypto.randomUUID();
	link.run(lead, worker, client);
	link.run(lead, other, crypto.randomUUID());
	await sessions().first().click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await close();
	win = await reopenTab(await launch(), 1);
	await expect(sessions().first()).toHaveAttribute("aria-expanded", "true");
	await expect(links()).toContainText("Delegated to");
	await expect(links()).toContainText(client);
	await shot("delegation");
	await links().getByRole("button", { name: "#3 · Reviewer" }).click();
	await expect(win.locator(".chat-bar")).toContainText("#3");
	await expect(links()).toContainText("Delegated from");
	await resize(560, 360);
	await expect(links().locator("code")).toBeInViewport({ ratio: 1 });
	await shot("delegation-narrow");
	await links().getByRole("button", { name: "#2 · Reviewer" }).click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await resize(1260, 840);
	await links().getByRole("button", { name: "#1 · Reviewer" }).click();
	await expect(win.locator("#page-1")).toHaveAttribute("aria-current", "page");
	await expect(sessions()).toHaveCount(1);
	await expect(win.locator(".chat-bar")).toContainText("#1");
	const draft = "For the first worker only.";
	await win.locator(".composer textarea").fill(draft);
	await shot("delegation-home");
	await close();
	win = await launch();
	await win.locator("#page-1").click();
	await expect(win.locator(".chat-bar")).toContainText("#1");
	await expect(win.locator(".composer textarea")).toHaveValue(draft);
	await win.locator("#page-2").click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await expect(win.locator(".composer textarea")).toHaveValue("");
	await button("Back").click();
	await expect(win.locator(".composer textarea")).toHaveValue(draft);
	await win.locator("#page-1").press("Delete");
	await confirmDelete(win);
	await win.locator("#page-2").click();
	await links().getByRole("button", { name: "#1 · Reviewer" }).click();
	await expect(win.locator(".chat[data-middle=true]")).toBeVisible();
	await expect(win.locator(".chat-bar")).toContainText("#1");
	await expect(win.locator(".composer textarea")).toHaveValue(draft);
	await close();
});

test("Usage reads only the selected Codex snapshot and clears stale totals", async (t) => {
	const { home, launch, create, resize, shot, close } = desktop(t);
	const daemon = await sharedDaemon(t, home);
	const win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	for (let i = 1; i <= 2; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const [a, b] = [...daemon.threads.values()];
	const report = `${JSON.stringify({
		type: "event_msg",
		payload: {
			type: "token_count",
			info: {
				total_token_usage: {
					input_tokens: 100,
					cached_input_tokens: 0,
					output_tokens: 20,
					reasoning_output_tokens: 5,
					total_tokens: 120,
				},
				last_token_usage: { total_tokens: 3 },
			},
		},
	})}\n`;
	const data =
		report.repeat(2) +
		'{"type":"response_item","payload":{"text":"private sentinel"}}\n';
	writeFileSync(a.path, data);
	await resize(560, 360);
	const actions = button("Conversation actions");
	const dialog = win.getByRole("dialog");
	await actions.first().click();
	const start = daemon.calls.length;
	await button("Usage").click();
	await expect(dialog.locator("dd")).toHaveText(["100", "0", "20", "5", "120"]);
	await expect(dialog).toContainText("Latest saved Codex snapshot");
	await expect(dialog).not.toContainText("private sentinel");
	await shot("usage");
	assert.equal(readFileSync(a.path, "utf8"), data);
	const calls = daemon.calls
		.slice(start)
		.filter((c) => !c.observer && c.method.startsWith("thread/"));
	assert.deepEqual(
		calls.map((c) => [c.method, c.params.threadId, c.params.includeTurns]),
		Array(2).fill(["thread/read", a.id, false]),
	);
	let reads = 0;
	daemon.onMetadata = () => {
		if (++reads === 2) {
			renameSync(a.path, `${a.path}.old`);
			writeFileSync(a.path, data);
		}
	};
	await button("Usage").click();
	await expect(dialog).toContainText("Token usage unavailable");
	await expect(dialog.locator("dd")).toHaveCount(0);
	let release;
	daemon.onMetadata = (thread, send) => {
		if (thread.id !== a.id) return false;
		release = () => send({ thread });
		return true;
	};
	await button("Usage").click();
	await expect.poll(() => typeof release).toBe("function");
	await win.keyboard.press("Escape");
	await actions.last().click();
	daemon.onMetadata = undefined;
	release();
	writeFileSync(b.path, report.slice(0, -1));
	await button("Usage").click();
	await expect(dialog).toContainText("Token usage unavailable");
	writeFileSync(b.path, report.replace(',"reasoning_output_tokens":5', ""));
	await button("Usage").click();
	await expect(dialog.locator("dd")).toHaveText([
		"100",
		"0",
		"20",
		"Unavailable",
		"120",
	]);
	await close();
});

test("conversation actions keep the current draft and dismiss on a save failure", async (t) => {
	const { home, database, launch, create, close, title } = desktop(t);
	const daemon = await sharedDaemon(t, home);
	let win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	await title().fill("Authentication");
	for (let i = 1; i <= 4; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	await close();
	const db = nameConversations(database, "Review");
	win = await reopenTab(await launch(), 0);
	t.after(() => db.close());
	const threads = [...daemon.threads.values()];
	const sessions = win.locator(".session-open");
	await expect(sessions.getByText("Review")).toHaveCount(4);
	const calls = () => daemon.calls.filter((c) => !c.observer);
	const dialog = win.getByRole("dialog");
	await sessions.first().click({ button: "right" });
	await expect(dialog).toBeVisible();
	await expect(button("Saved watches")).toHaveCount(0);
	await button("Close actions").click();
	await sessions.first().click({ button: "right" });
	await button("Read in Rig").click();
	await expect(win.locator(".chat-bar")).toContainText("#1");
	await expect(win.locator(".history")).toContainText("No messages yet");
	const draft = win.getByRole("textbox", { name: "Message" });
	await draft.fill("Keep draft");
	daemon.fault = "id";
	await sessions.nth(1).press("Shift+F10");
	await button("Open in Herdr ↗").click();
	await expect(win.locator(".conversation-notice")).toContainText("#2");
	assert.equal(
		calls()
			.filter((c) => c.method === "thread/read")
			.at(-1).params.threadId,
		threads[1].id,
	);
	await expect(draft).toHaveValue("Keep draft");
	await button("Close conversation").click();
	await expect(win.locator("footer").getByRole("status")).toHaveText("Saved");
	db.exec("BEGIN IMMEDIATE");
	await title().fill("Blocked");
	await button("Conversation actions").first().click();
	await expect(dialog).toBeVisible();
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(dialog).toHaveCount(0);
	db.exec("ROLLBACK");
	await button("Retry").click();
	await expect(win.getByRole("status")).toHaveText("Saved");
	await expect(dialog).toHaveCount(0);
	await close();
});

test("All and page panels never sample activity directly", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	for (let i = 1; i <= 5; i++) {
		if (i === 1 || i === 5) await d.create();
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const ids = [...daemon.threads.keys()];
	daemon.threads.get(ids[4]).status.type = "active";
	await win.locator("#page-1").press("Delete");
	await confirmDelete(win);
	await click("Conversations");
	await click("All conversations");
	await expect(win.locator(".session-open")).toHaveCount(5);
	await expect(win.locator(".activity")).toHaveCount(0);
	await expect(win.locator('.past-badge[title="Not checked"]')).toHaveCount(5);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await win.locator("#page-1").click();
	await expect(win.locator(".activity")).toHaveText(
		Array(4).fill("Not checked"),
	);
	assert.equal(await win.evaluate(() => "activity" in window.pages), false);
	await d.close();
});

test("All conversations starts and imports without creating a page", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await click("All conversations");
	await click("+ New");
	await click("New Codex");
	const cancelled = await plannedFolder(win, d.profile);
	await click("Cancel");
	assert.ok(!existsSync(cancelled));
	await click("+ New");
	await click("New Codex");
	const cwd = await plannedFolder(win, d.profile);
	await click("Start Codex");
	const rows = win.locator(".session-open");
	await expect(rows.first()).toContainText("No node");
	const [thread] = daemon.threads.values();
	assert.equal(thread.cwd, cwd);

	const id = crypto.randomUUID();
	const path = thread.path.replace(thread.id, id);
	writeFileSync(path, "{}");
	daemon.threads.set(id, {
		...thread,
		id,
		sessionId: id,
		path,
		cwd: d.home,
		name: "Prior work",
	});
	await click("+ New");
	await click("Link existing Codex");
	await win.getByText("Prior work", { exact: true }).click();
	await expect(rows).toHaveCount(2);
	await expect(rows.last()).toContainText("No node");
	await expect(rows.locator(".activity")).toHaveCount(0);
	await d.shot("no-node");
	const db = fixtureDatabase(d.database);
	try {
		assert.equal(db.prepare("SELECT count(*) AS n FROM pages").get().n, 0);
		assert.equal(db.prepare("SELECT count(*) AS n FROM links").get().n, 0);
		assert.equal(
			db.prepare("SELECT cwd FROM conversations WHERE session=?").get(id).cwd,
			d.home,
		);
	} finally {
		db.close();
	}
	await d.close();
});

test("All conversations includes put-away rows and shows each live chat once", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Rendering", "", null],
		[2, "b", "Frame budget", "", null],
		[3, "c", "Completed", "", null, 3, 1],
	]);
	const add = db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
	);
	const link = db.prepare("INSERT INTO links(rig,node) VALUES(?,?)");
	for (let n = 0; n < 85; n++) {
		const key = crypto.randomUUID();
		add.run(key, crypto.randomUUID());
		for (const id of n === 0 ? [1, 2] : n === 1 ? [] : [3]) link.run(key, id);
	}
	const win = await d.launch();
	const rows = win.locator(".session-open");
	for (const id of [1, 2]) {
		await win.locator(`#page-${id}`).click();
		await expect(rows).toHaveCount(1);
		await expect(rows.first().locator("bdi")).toHaveText("#1");
		await expect(rows.first()).toHaveAccessibleName(/^Codex #1\b/);
	}
	await win.getByRole("button", { name: "Conversations", exact: true }).click();
	await win.getByRole("button", { name: "All conversations" }).click();
	await expect(rows).toHaveCount(85);
	await expect(rows.first()).toContainText("Rendering · Frame budget");
	await expect(rows.nth(1)).toContainText("No node");
	await d.shot("put-away");
	await expect(rows).toHaveCount(85);
	await expect(rows.last()).toContainText("Put away");
	await win.locator("#page-1").click();
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await win.locator("#page-3").click();
	await expect(rows).toHaveCount(4);
	await win.locator(".more-here").click();
	await expect(rows).toHaveCount(83);
	await d.close();
});

test("journal links survive restart and deletion of the source node", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "one", "Source", "", null],
		[2, "two", "Plan", "Notes", null],
		[3, "three", "Plan", "", null],
	]);
	const rig = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
	const threadId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
	const send = (request) =>
		JSON.parse(
			execFileSync(resolve("target/debug/rig-core"), ["bridge", d.database], {
				env: { HOME: d.home },
				input: `${JSON.stringify({ id: 1, ...request })}\n`,
			}),
		).value;
	db.prepare(
		"INSERT INTO conversations(rig,cwd,account,root,session,provider) VALUES(?,'nodes/1','Local',?,?,'codex')",
	).run(rig, join(d.home, ".codex"), threadId);
	db.prepare("INSERT INTO links(rig,node) VALUES(?,1)").run(rig);
	const attempt = crypto.randomUUID();
	const owner = socketServer().listen(`\0rig-review-${attempt}`);
	t.after(() => owner.close());
	await once(owner, "listening");
	const { version } = send({ op: "journalAuto", action: "status", rig });
	assert.deepEqual(
		send({
			op: "journalAuto",
			action: "claim",
			rig,
			version,
			expected: 0,
			manual: true,
			attempt,
		}),
		{ attempt },
	);
	assert.equal(
		send({
			op: "journalCommit",
			attempt,
			rig,
			threadId,
			expected: 0,
			from: 0,
			to: 2,
			firstTurnId: "a",
			lastTurnId: "b",
			fingerprint: "fixture",
			body: "Both tabs share a lock.",
		}).published,
		2,
	);
	let win = await d.launch();
	await d.rows().first().click();
	const button = (name) => win.getByRole("button", { name, exact: true });
	const page = (id) => win.locator(`#page-${id}`);
	await win.locator(".session-open").click();
	await button("Journal").click();
	await button("Link pages…").click();
	for (const n of [2, 3]) {
		const checkbox = win.getByRole("checkbox", { name: `Plan #${n}` });
		await checkbox.click();
		await expect(checkbox).toBeChecked();
	}
	await button("Done").click();
	await expect(button("Pages · 2")).toBeVisible();
	await d.title().fill("Renamed");
	await d.saved();
	await page(2).click();
	await d.close();
	win = await reopenTab(await d.launch(), 1);
	const links = () => button("Journal links · 1");
	await links().click();
	await expect(win.getByRole("dialog")).toContainText("Codex #1");
	await expect(win.getByRole("dialog")).toContainText(
		"Both tabs share a lock.",
	);
	await button("Turns 1–2").click();
	await expect(win.getByRole("dialog")).toContainText(
		"Exact source unavailable",
	);
	await button("Done").click();
	await expect(d.body()).toHaveText("Notes");
	await page(1).press("Delete");
	await confirmDelete(win);
	await expect(page(1)).toHaveCount(0);
	await links().click();
	await expect(win.getByRole("dialog")).toContainText(
		"Both tabs share a lock.",
	);
	await button("Done").click();
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await page(2).click();
	await links().click();
	await button("Unlink").click();
	await expect(win.getByRole("dialog")).toContainText("No linked entries");
	await button("Done").click();
	await page(3).click();
	await links().click();
	await expect(win.getByRole("dialog")).toContainText(
		"Both tabs share a lock.",
	);
	await d.close();
});

for (const kind of ["timer", "conversation", "both"])
	test(`Chat shows the wake condition and Wake now ends only that wait: ${kind}`, async (t) => {
		const { d, win, daemon, end, field } = await busyConversation(t);
		const [actor] = daemon.threads.values();
		if (kind !== "timer") {
			await seedChat(win, "codex");
			const worker = [...daemon.threads.values()][1];
			worker.turns = [
				{
					...assignmentTurn(crypto.randomUUID(), "Checking"),
					status: "inProgress",
					completedAt: null,
				},
			];
			worker.status = { type: "active", activeFlags: [] };
			daemon.changed(worker);
		}
		await win.evaluate(() => window.pages.pauseWakes(false));
		const request = crypto.randomUUID();
		const { stdout } = await promisify(execFile)(
			resolve("target/debug/rig"),
			[
				"conversation",
				"wait",
				...(kind === "timer" ? [] : ["2"]),
				...(kind === "conversation" ? [] : ["--in", "6m"]),
				"--request-id",
				request,
				"--profile",
				d.profile,
			],
			{
				cwd: actor.cwd,
				env: {
					HOME: d.home,
					CODEX_SESSION_ID: actor.id,
					CODEX_THREAD_ID: actor.id,
				},
				timeout: 5000,
			},
		);
		const answer = JSON.parse(stdout);
		assert.equal(answer.waiting, true);
		await field.fill("Keep my draft");
		end({ completedAt: Math.floor(Date.now() / 1000) });
		const wake = win.getByRole("button", { name: "Wake now" });
		await expect(wake).toBeEnabled();
		const timer = win.locator(".chat-wake time");
		if (kind !== "timer")
			await expect(win.locator(".chat-wake .wait-links")).toContainText("#2");
		if (kind === "conversation") await expect(timer).toHaveCount(0);
		else {
			await expect(timer).toHaveAttribute(
				"datetime",
				new Date(answer.deadline * 1000).toISOString(),
			);
			await expect(timer).toContainText("6 min");
		}
		await d.shot(`chat-wake-${kind}`);
		await win.evaluate(() => window.pages.pauseWakes(true));
		await expect(wake).toBeDisabled();
		await expect(win.locator(".chat-wake")).toContainText("Wakes paused");
		await win.evaluate(() => window.pages.pauseWakes(false));
		const sent = [];
		daemon.add = (p, reply) => {
			sent.push(p.input[0].text);
			reply({ queuedSubmission: { ...p, id: "manual" } });
		};
		await wake.click();
		await expect.poll(() => sent.length).toBe(1);
		assert.ok(sent[0].includes(`Rig wake · ${request}`));
		assert.ok(sent[0].includes("Manual wake"));
		await expect(wake).toHaveCount(0);
		await expect(field).toHaveValue("Keep my draft");
		await d.close();
	});
