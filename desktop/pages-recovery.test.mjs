import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	confirmDelete,
	coreFixture,
	desktop,
	fixtureRequest,
	fixtures,
	reopenTab,
	seedChat,
	seedTree,
	sharedDaemon,
} from "./fixture-pages.mjs";

for (const kind of ["bind", "rows"])
	test(`desktop keeps the launch after losing the ${kind} receipt`, async (t) => {
		const d = desktop(t);
		const daemon = await sharedDaemon(t, d.home);
		const win = await d.launch();
		const click = (name) =>
			win.getByRole("button", { name, exact: true }).click();
		await d.create();
		await seedChat(win, "codex");
		const original = win.getByRole("group", { name: "Codex #1" });
		await expect(original).toBeVisible();
		const { db, startCore, cut } = coreFixture(t, d);
		await startCore();
		await click("All conversations");
		await click("+ New");
		await click("New Codex");
		const saved = () =>
			db.prepare("SELECT session FROM conversations WHERE number=2").get();
		await cut(
			kind,
			() => click("Start Codex"),
			() => !!saved()?.session,
		);
		const notice = win.locator(".conversation-notice");
		if (kind === "bind") {
			await expect(notice).toContainText(`Session ${saved().session} started`);
			await expect(notice).toContainText("could not confirm saving");
		} else {
			await expect(notice).toContainText("Conversation added");
			await expect(notice).toContainText("could not refresh");
		}
		await expect(original).toBeVisible();
		await d.shot(`lost-${kind}`);
		await startCore();
		await click("Refresh list");
		await expect(notice).toHaveCount(0);
		await expect(win.getByRole("group", { name: "Codex #2" })).toBeVisible();
		assert.equal(
			daemon.calls.filter((c) => c.method === "thread/start").length,
			2,
		);
		await d.close();
	});

test("CLI and desktop share launch authority across Core replacement", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	mkdirSync(d.profile);
	fixtureRequest(d.home, d.database, { op: "create", token: "page" });
	const { db, startCore, stopCore, cut, buffered, noReplay } = coreFixture(
		t,
		d,
	);
	const env = { HOME: d.home };
	function invoke(bin, args, input) {
		let child;
		const result = new Promise((resolve, reject) => {
			child = execFile(
				`target/debug/${bin}`,
				args,
				{ env, timeout: 12000 },
				(error, stdout) => {
					if (!stdout) return reject(error ?? new Error("missing reply"));
					resolve({ code: error?.code ?? 0, ...JSON.parse(stdout) });
				},
			);
			child.stdin.end(input);
		});
		return { pid: child.pid, result };
	}
	const cli = (key) =>
		invoke("rig", [
			"conversation",
			"create",
			"--profile",
			d.profile,
			"--page",
			"1",
			"--request-id",
			key,
			"--name",
			"Worker",
		]);
	const bridge = (request) =>
		invoke(
			"rig-core",
			["bridge", d.database],
			JSON.stringify({ id: 1, op: "conversation", page: 1, request }),
		).result.then((r) => r.value);
	const preview = async () =>
		(await bridge({ action: "preview", provider: "codex" })).preview;
	const starts = () =>
		daemon.calls.filter((c) => c.method === "thread/start").length;
	const saved = (key) =>
		db.prepare("SELECT session FROM conversations WHERE rig=?").get(key);
	await startCore();
	const first = await preview();
	let release;
	daemon.onMetadata = (thread, send) => {
		release = () => send({ thread });
		return true;
	};
	const winner = cli(first.key);
	await expect.poll(() => typeof release).toBe("function");
	assert.equal(saved(first.key).session, null);
	await stopCore();
	await startCore();
	const start = (preview) => bridge({ action: "start", preview });
	assert.match((await start(first)).message, /pending/);
	assert.equal((await cli(crypto.randomUUID()).result).code, 1);
	assert.equal(starts(), 1);
	daemon.onMetadata = undefined;
	await cut("bind", release, () => saved(first.key).session !== null);
	const lostBind = await winner.result;
	assert.equal(lostBind.code, 2);
	assert.equal(lostBind.id, first.key);
	assert.equal(lostBind.threadId, saved(first.key).session);
	assert.equal(lostBind.creation, "started");
	assert.equal(lostBind.binding, "unconfirmed");
	assert.match(lostBind.message, /could not confirm saving/);
	await startCore();
	const receipt = await cli(first.key).result;
	assert.equal(receipt.code, 0);
	assert.equal(saved(first.key).session, receipt.threadId);
	assert.equal((await start(first)).message, "");
	assert.equal(starts(), 1);
	for (const kind of ["reserve", "bind"]) {
		const key = crypto.randomUUID();
		let child;
		await buffered(
			kind,
			() => {
				child = cli(key);
			},
			() => child.pid,
		);
		const result = await child.result;
		assert.equal(result.code, 0);
		assert.equal(result.threadId, saved(key).session);
		noReplay();
	}
	assert.equal(starts(), 3);
	const second = await preview();
	const [desktopResult, concurrent] = await Promise.all([
		start(second),
		cli(second.key).result,
	]);
	assert.match(desktopResult.message, /^$|pending/);
	assert.ok([0, 2].includes(concurrent.code));
	const replay = await cli(second.key).result;
	assert.equal(replay.threadId, saved(second.key).session);
	assert.equal(starts(), 4);

	// Lose the committed reservation before the caller can accept its authority.
	const third = await preview();
	let lost;
	await cut(
		"reserve",
		() => {
			lost = cli(third.key);
		},
		() => saved(third.key)?.session === null,
	);
	const refusal = await lost.result;
	assert.equal(refusal.code, 1);
	assert.ok(refusal.error);
	await startCore();
	const pending = await cli(third.key).result;
	assert.equal(pending.code, 2);
	assert.equal(pending.creation, "uncertain");
	assert.equal(pending.id, third.key);
	assert.match((await start(third)).message, /pending/);
	assert.equal(starts(), 4);
	assert.equal(db.prepare("SELECT count(*) n FROM conversations").get().n, 5);
	const next = await preview();
	const stale = await bridge({
		action: "start",
		preview: next,
		acknowledged: [first.key],
	});
	assert.match(stale.message, /uncertain/);
	assert.equal(starts(), 4);
	const approved = await bridge({
		action: "start",
		preview: next,
		acknowledged: [third.key],
	});
	assert.equal(approved.message, "");
	assert.ok(approved.rows.some((row) => row.key === next.key && row.bound));
	assert.equal(starts(), 5);
	const id = crypto.randomUUID();
	const root = join(d.home, ".codex");
	const path = join(
		root,
		"sessions",
		`rollout-2026-01-02T03-04-05-${id}.jsonl`,
	);
	writeFileSync(path, "{}");
	daemon.threads.set(id, {
		id,
		sessionId: id,
		cwd: d.home,
		path,
		ephemeral: false,
		turns: [],
		status: { type: "idle" },
		name: "Imported",
	});
	const link = { action: "link", selection: { id, root, cwd: d.home } };
	let linking;
	await cut(
		"rows",
		() => {
			linking = bridge(link);
		},
		() => !!db.prepare("SELECT rig FROM conversations WHERE session=?").get(id),
	);
	const imported = await linking;
	assert.match(imported.message, /Conversation linked/);
	assert.match(imported.message, /could not refresh/);
	assert.equal(imported.rows, undefined);
	await startCore();
	assert.match((await bridge(link)).message, /linked/);
	const rows = (await bridge(link)).rows;
	assert.equal(rows.length, 7);
	assert.equal(rows.at(-1).imported, true);
	assert.equal(rows.at(-1).name, "Imported");
	assert.equal(starts(), 5);
});

test("page writes follow Core across interruption and lost receipts", {
	timeout: 45000,
}, async (t) => {
	const d = desktop(t);
	let win = await d.launch();
	await d.create();
	await d.title().fill("Atlas");
	await d.saved();
	const editor = d.electronPid();
	const core = coreFixture(t, d);
	const { db, startCore, stopCore, signal } = core;
	async function blocked(action) {
		await core.blocked(action);
		assert.equal(d.electronPid(), editor);
	}
	const row = (id) => win.locator(`#page-${id}`);
	const title = () =>
		db.prepare("SELECT title FROM pages WHERE id=2").get().title;
	await startCore();
	await d.saved();
	await d.create();
	await d.title().fill("Notes");
	await d.saved();
	await d.create();
	await expect(row(3)).toBeVisible();
	await row(3).press("Delete");
	await confirmDelete(win);
	await expect(d.rows()).toHaveCount(2);
	await row(2).click();
	await expect(d.title()).toBeEditable();
	await blocked(() => d.title().fill("Interrupted"));
	await stopCore();
	db.exec("ROLLBACK");
	await expect(win.getByRole("status")).toContainText("Not saved yet");
	await d.requestClose();
	await expect(d.title()).toHaveValue("Interrupted");
	assert.equal(title(), "Notes");
	await startCore();
	await d.saved();
	// Queue a newer revision while the first cannot commit.
	await blocked(() => d.title().fill("Older"));
	await d.title().fill("Newer");
	await row(1).click();
	db.exec("ROLLBACK");
	await d.saved();
	assert.equal(title(), "Newer");
	await expect(d.title()).toHaveValue("Atlas");
	await row(2).click();

	db.exec(`CREATE TABLE changes(kind);
 CREATE TRIGGER saved AFTER UPDATE OF title,body ON pages BEGIN INSERT INTO changes VALUES('save'); END;
 CREATE TRIGGER moved AFTER UPDATE OF parent_id,position ON pages BEGIN INSERT INTO changes VALUES('move'); END;
 CREATE TRIGGER deleted AFTER UPDATE OF deleted ON pages BEGIN INSERT INTO changes VALUES('delete'); END;`);
	const count = (kind) =>
		db.prepare("SELECT count(*) n FROM changes WHERE kind=?").get(kind).n;

	await expect(d.title()).toBeEditable();
	await core.buffered("save", () => d.title().fill("Confirmed"), d.electronPid);
	assert.equal(title(), "Confirmed");
	await d.saved();
	assert.equal(d.electronPid(), editor);
	core.noReplay();
	assert.equal(count("save"), 1);
	async function loseReceipt(kind, action, committed) {
		await core.cut(kind, action, committed);
		assert.equal(d.electronPid(), editor);
		await expect(win.locator("footer")).toContainText(
			/reconnecting|refresh pages|confirm|save/i,
		);
		await startCore();
		await expect(win.locator("footer")).not.toContainText(/reconnecting/i);
		if (kind !== "save") {
			await expect(win.getByRole("navigation")).toHaveAttribute(
				"aria-busy",
				"false",
			);
			if (await win.getByText(/refresh pages/).count()) await d.retry();
			await win.getByRole("button", { name: "Dismiss", exact: true }).click();
		}
		await expect(win.getByRole("alert")).toHaveCount(0);
	}
	await loseReceipt(
		"save",
		() => d.title().fill("Recovered"),
		() => title() === "Recovered",
	);
	await d.saved();
	assert.equal(count("save"), 2);
	await loseReceipt(
		"move",
		() => row(2).press("Alt+ArrowRight"),
		() => count("move") === 1,
	);
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"false",
	);
	assert.equal(count("move"), 1);
	assert.equal(
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id,
		1,
	);
	await loseReceipt(
		"delete",
		async () => {
			await row(1).press("Delete");
			await confirmDelete(win);
		},
		() => count("delete") === 2,
	);
	assert.equal(count("delete"), 2);
	await expect(d.rows()).toHaveCount(0);
	await loseReceipt(
		"restore",
		() => win.getByRole("button", { name: /Undo deletion/ }).click(),
		() => count("delete") === 4,
	);
	assert.equal(count("delete"), 4);
	await expect(d.rows()).toHaveCount(2);
	await expect(
		win.getByRole("button", { name: /Undo deletion/ }),
	).toBeVisible();
	await row(2).click();
	await expect(d.title()).toHaveValue("Recovered");
	await d.shot("core-recovered");
	await blocked(d.requestClose);
	await stopCore();
	db.exec("ROLLBACK");
	await expect(win.getByRole("alert")).toContainText("layout");
	await startCore();
	// Core status precedes the window reconnect. Wait for the window before closing again.
	await expect(win.locator("footer")).not.toContainText(/reconnecting/i);
	await d.close();
	// A paused owner must block the initial list, never yield a local snapshot.
	signal("SIGSTOP");
	win = await d.launch(d.profile, undefined, undefined, false);
	await expect(win.getByRole("alert")).toContainText("open", {
		timeout: 10000,
	});
	signal("SIGCONT");
	await win.locator("#page-2").click();
	await expect(d.title()).toHaveValue("Recovered");
	await expect(d.rows()).toHaveText(["Atlas", "Recovered"]);
	await d.close();
	await stopCore("SIGTERM");
});

test("open tabs resume after two restarts with direction, tree and focus", async (t) => {
	const d = desktop(t);
	const lines = Array.from({ length: 160 }, (_, i) => `Paragraph ${i}`).join(
		"\n",
	);
	seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 60 }, (_, i) => [
			i + 1,
			`t${i}`,
			`Note ${i}`,
			lines,
			null,
		]),
	);
	let win = await d.launch();
	await d.rows().first().click();
	const scroll = () =>
		win.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await d.body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	await expect.poll(scroll).toBeGreaterThan(1000);
	await win.locator(".cm-scroller").evaluate((el) => {
		el.scrollTop = 1327;
	});
	// CodeMirror measures newly visible lines and adjusts its scroll anchor.
	await win.evaluate(
		() =>
			new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			),
	);
	const middle = await scroll();
	await d.rows().nth(1).click();
	await d.body().press("Control+Home");
	await win.keyboard.press("ArrowRight");
	await win
		.locator("nav")
		.first()
		.evaluate((el) => {
			el.scrollTop = 540;
		});
	for (let i = 0; i < 2; i++) {
		await d.close();
		win = await d.launch();
		await expect
			.poll(() =>
				win
					.locator("nav")
					.first()
					.evaluate((el) => el.scrollTop),
			)
			.toBe(540);
		await reopenTab(win, 1);
		await expect(d.body()).toBeFocused();
		await expect(d.rows().nth(1)).toBeInViewport({ ratio: 1 });
		await win
			.locator("nav")
			.first()
			.evaluate((el) => {
				el.scrollTop = 540;
			});
	}
	await win.keyboard.insertText("!");
	await expect(d.body().locator(".cm-line").first()).toHaveText("P!aragraph 0");
	await d.rows().first().click();
	await expect.poll(scroll).toBe(middle);
	await d.body().focus();
	await expect
		.poll(() => win.evaluate(() => window.getSelection().toString()))
		.toBe("Paragraph 159");
	await win.keyboard.press("Shift+ArrowRight");
	await expect
		.poll(() => win.evaluate(() => window.getSelection().toString()))
		.toBe("aragraph 159");
	await d.close();
});

test("hidden Codex replies survive close veto, storage retry and journal reopen", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	const reply = () => win.getByRole("textbox", { name: "Message" });
	await d.create();
	const { instance } = d.probe();
	const texts = ["  \n  ", `${"✓".repeat(23000)} \n`];
	try {
		for (const [index, text] of texts.entries()) {
			await seedChat(win, "codex");
			await win
				.getByRole("group", { name: `Codex #${index + 1}`, exact: true })
				.locator(".session-open")
				.click();
			if (text === texts[1]) chmodSync(d.profile, 0o500);
			await reply().fill(text);
		}
		await button("Journal").click();
		// An autosave can already be showing the error. Keep writes denied
		// until the close attempt itself has finished flushing both drafts.
		assert.equal(d.probe(instance).status, "veto");
		await expect(win.locator("footer").getByRole("alert")).toContainText(
			"save Codex reply",
		);
	} finally {
		chmodSync(d.profile, 0o700);
	}
	await d.retry();
	await d.saved();
	await d.close();
	win = await reopenTab(await d.launch());
	await expect(button("Journal")).toHaveAttribute("aria-pressed", "true");
	await button("Close journal").click();
	await expect(reply()).toHaveValue(texts[1]);
	await expect(button("Send")).toBeDisabled();
	await win.locator(".session-open").first().click();
	await expect(reply()).toHaveValue(texts[0]);
	await expect(button("Send")).toBeDisabled();
	await reply().fill("");
	await d.close();
	win = await reopenTab(await d.launch());
	await expect(reply()).toBeEditable();
	await expect(reply()).toHaveValue("");
	assert.equal(
		daemon.calls.filter((c) => c.method === "thread/queue/add").length,
		0,
	);
	await d.close();
});

test("Send starts one message while See is checking", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const draft = win.locator(".composer textarea");
	await draft.fill("Start here");
	const [thread] = daemon.threads.values();
	const current = () =>
		win.evaluate(
			async (id) =>
				(await window.pages.act(id, { kind: "read", client: null })).snapshot
					.current,
			thread.name.slice(4),
		);
	await expect.poll(current, { timeout: 15000 }).toBe(true);
	daemon.holdSee = true;
	daemon.changed(thread);
	await expect.poll(() => typeof daemon.releaseSee).toBe("function");
	await expect.poll(current).toBe(false);
	daemon.start = (params, reply) => {
		const turn = {
			id: crypto.randomUUID(),
			status: "completed",
			completedAt: 12,
			items: [
				{
					type: "userMessage",
					clientId: params.clientUserMessageId,
					content: params.input,
				},
			],
		};
		thread.turns.push(turn);
		reply({ turn });
	};
	await expect(button("Send")).toBeEnabled({ timeout: 1000 });
	await button("Send").click();
	await expect.poll(() => thread.turns.length, { timeout: 1500 }).toBe(1);
	assert.equal(await current(), false);
	daemon.holdSee = false;
	daemon.releaseSee();
	await expect(draft).toHaveValue("");
	await d.close();
	assert.equal(daemon.calls.filter((c) => c.method === "turn/start").length, 1);
	assert.deepEqual(thread.turns[0].items[0].content, [
		{ type: "text", text: "Start here" },
	]);
});

test("close refuses a racing send but saves its exact editable reply", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const text = "  pending ✓\n";
	await win.locator(".composer textarea").fill(text);
	await expect(button("Send")).toBeEnabled();
	await win.locator(".composer textarea").focus();
	// Main has closed admission, but the renderer hasn't received close yet.
	await d.evaluateHandle(({ BrowserWindow }) => {
		const contents = BrowserWindow.getAllWindows()[0].webContents;
		const send = contents.send.bind(contents);
		contents.send = (channel, ...args) => {
			if (channel !== "close") return send(channel, ...args);
			void contents
				.executeJavaScript(
					'document.querySelector(".composer .write-send").click()',
				)
				.then(() => send(channel, ...args));
		};
	});
	await d.close();
	win = await reopenTab(await d.launch());
	const reply = win.locator(".composer textarea");
	await expect(reply).toBeEditable();
	await expect(reply).toBeFocused();
	await expect(reply).toHaveValue(text);
	assert.equal(
		daemon.calls.filter((c) => c.method === "thread/queue/add").length,
		0,
	);
	await d.close();
});

test("close waits for a hidden Codex refusal", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	await expect(win.locator(".history")).toContainText("No messages yet");
	// Now still requires a provider response. Later is committed in Rig first.
	// Let the initial read finish before gating the send's metadata request.
	await win.locator(".composer textarea").fill("refused");
	await expect(button("Send")).toBeEnabled();
	let reject;
	daemon.onMetadata = (thread, send) => {
		if (reject) {
			thread.canAcceptDirectInput = false;
			return false;
		}
		reject = () => send({ thread: { ...thread, canAcceptDirectInput: false } });
		return true;
	};
	await button("Send").click();
	await expect.poll(() => typeof reject).toBe("function");
	await button("Close conversation").click();
	const closed = d.close();
	await expect(win.locator(".stage")).toHaveAttribute("inert", "");
	reject();
	await closed;
	daemon.onMetadata = undefined;
	win = await reopenTab(await d.launch());
	await expect(win.locator(".session-open")).toHaveAttribute(
		"aria-expanded",
		"false",
	);
	await win.locator(".session-open").click();
	await expect(win.locator(".composer textarea")).toBeEditable();
	await expect(win.locator(".composer textarea")).toHaveValue("refused");
	await d.close();
});

test("changed note resets a saved selection before editing", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "First", "long note", null]]);
	let win = await d.launch();
	await d.rows().first().click();
	await d.body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	await d.close();
	fixtureRequest(d.home, d.database, {
		op: "save",
		page: { id: 1, title: "First", body: "New" },
	});
	win = await reopenTab(await d.launch());
	await expect(d.body()).toHaveText("New");
	await win.keyboard.insertText("!");
	await expect(d.body()).toHaveText("!New");
	await d.close();
});
