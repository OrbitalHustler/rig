import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	coreFixture,
	delayedInvocation,
	desktop,
	desktopCheckout,
	dispatchFixture,
	externalChange,
	fixtureRequest,
	fixtures,
	reopenTab,
	seedChat,
	seedTree,
	sharedDaemon,
	sharedEditor,
	stopTrial,
	trial,
} from "./fixture-pages.mjs";

test("a dirty reply cannot show Saved before send preparation", async (t) => {
	const d = delayedInvocation(
		t,
		'ipcRenderer.invoke("act", id, request)',
		undefined,
		"send",
	);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const text = "first reply before debounce";
	const reply = win.locator(".composer textarea");
	await expect(reply).toBeEditable();
	// Editing is available during catch-up. Wait for Send before making the
	// final edit and clicking in the same task, ahead of the draft debounce.
	await reply.fill("first");
	await expect(win.locator(".composer .queue-send")).toBeEnabled();
	await reply.evaluate((el, value) => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		).set.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
		el.closest(".composer").querySelector(".queue-send").click();
	}, text);
	await expect(win.locator("body")).toHaveAttribute("data-held", "yes");
	await expect(win.locator(".outgoing")).toContainText("Sending");
	await expect(win.locator("footer output")).toHaveText("Saving…", {
		timeout: 800,
	});
	assert.equal(
		daemon.calls.filter((x) => x.method === "thread/queue/add").length,
		0,
	);
	daemon.add = (params, reply) =>
		reply({ queuedSubmission: { ...params, id: "accepted" } });
	await d.evaluateHandle(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].webContents.send("release-held"),
	);
	await d.saved();
	await d.close();
});

test("a failed hidden reply stays accessible before retry", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	const open = win.locator(".session-open");
	await open.click();
	const reply = win.locator(".composer textarea");
	chmodSync(d.profile, 0o500);
	try {
		await reply.fill("do not hide this text");
		await button("Close conversation").click();
		await expect(win.locator("footer")).toContainText("save Codex reply");
		await d.requestClose();
		await expect(open).toBeEnabled({ timeout: 1200 });
		await open.click();
		await expect(reply).toHaveValue("do not hide this text");
		await reply.fill("copy or edit while offline");
		await expect(button("Link existing Codex")).toBeDisabled();
	} finally {
		chmodSync(d.profile, 0o700);
	}
	await d.retry();
	await d.saved();
	await d.close();
	const restored = await reopenTab(await d.launch());
	await expect(restored.locator(".composer textarea")).toHaveValue(
		"copy or edit while offline",
	);
	assert.equal(
		daemon.calls.filter((c) => c.method === "thread/queue/add").length,
		0,
	);
	await d.close();
});

test("close during initial list retains the previously saved view", async (t) => {
	const d = desktop(t);
	seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 60 }, (_, i) => [
			i + 1,
			`p${i}`,
			`Page ${i}`,
			"text",
			null,
		]),
	);
	let win = await d.launch();
	await d.rows().first().click();
	await d.title().focus();
	await win
		.locator("nav")
		.first()
		.evaluate((el) => {
			el.scrollTop = 500;
		});
	await d.close();
	const held = delayedInvocation(t, 'ipcRenderer.invoke("list")', "close");
	win = await held.launch(d.profile);
	await expect(win.locator("body")).toHaveAttribute("data-held", "yes");
	await held.close(false, true);
	const log = readFileSync(join(d.profile, "logs", "desktop.log"), "utf8");
	assert.deepEqual(
		log
			.trim()
			.split("\n")
			.slice(-2)
			.map((line) => JSON.parse(line).event),
		["start", "stop"],
	);
	win = await d.launch();
	await expect
		.poll(() =>
			win
				.locator("nav")
				.first()
				.evaluate((el) => el.scrollTop),
		)
		.toBe(500);
	await reopenTab(win);
	await expect(d.title()).toBeFocused({ timeout: 1200 });
	await d.close();
});

test("narrow restore focuses the visible Journal control", async (t) => {
	const d = desktop(t);
	await sharedDaemon(t, d.home);
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	await d.resize(740, 640);
	await button("Journal").click();
	await d.close();
	win = await reopenTab(await d.launch(d.profile, undefined, [740, 640]));
	await expect(button("Journal")).toHaveAttribute("aria-pressed", "true");
	await expect(button("Journal")).toBeFocused({ timeout: 1200 });
	await d.resize(1100, 640);
	await d.body().focus();
	await d.close();
	win = await reopenTab(await d.launch(d.profile, undefined, [740, 640]));
	// The stacked editor remains visible, so its saved focus survives too.
	await expect(d.body()).toBeFocused();
	await expect(button("Journal")).toHaveAttribute("aria-pressed", "true");
	await d.close();
});

test("restoring the sole hidden tab selects its editor", async (t) => {
	const d = sharedEditor(t);
	seedTree(t, d.profile, d.database, [[1, "a", "A", "Before", null]]);
	const win = await d.launch();
	await d.rows().first().click();
	await expect(d.body()).toHaveText("Before");
	externalChange(d, "delete");
	await expect(win.getByText("No nodes", { exact: true })).toBeVisible();
	externalChange(d, "restore");
	await expect(win.getByRole("tab")).toBeVisible();
	await expect(d.body()).toHaveText("Before", { timeout: 1500 });
	await d.body().press("End");
	await win.keyboard.insertText("!");
	await d.saved();
	await d.create();
	await d.title().fill("Other");
	await d.saved();
	await d.body().focus();
	externalChange(d, "delete");
	await expect(d.rows()).toHaveCount(1);
	externalChange(d, "restore");
	await expect(d.rows()).toHaveCount(2);
	await expect(d.title()).toHaveValue("Other");
	await expect(d.body()).toBeFocused();
	await win.keyboard.press("Control+w");
	await win.keyboard.press("Control+w");
	await expect(
		win.getByRole("button", { name: "Conversations", exact: true }),
	).toHaveAttribute("aria-current", "true");
	await expect(win.getByRole("tab")).toHaveCount(0);
	externalChange(d, "delete");
	await expect(d.rows()).toHaveCount(1);
	externalChange(d, "restore");
	await expect(d.rows()).toHaveCount(2);
	await expect(
		win.getByRole("button", { name: "Conversations", exact: true }),
	).toHaveAttribute("aria-current", "true");
	await expect(win.getByRole("tab")).toHaveCount(0);
	await d.close();
});

test("deleted page keeps its failed reply available for copying", async (t) => {
	const d = delayedInvocation(
		t,
		'ipcRenderer.invoke("act", id, request)',
		undefined,
		"edit",
	);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const text = "  Keep me ✓\n ";
	await win.locator(".composer textarea").fill(text);
	await expect(win.locator("body")).toHaveAttribute("data-held", "yes");
	externalChange(d, "delete");
	await expect(d.rows()).toHaveCount(0);
	const release = () =>
		d.evaluateHandle(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows()[0].webContents.send("release-held"),
		);
	chmodSync(d.profile, 0o500);
	try {
		await release();
		await expect(win.locator("footer")).toContainText("save Codex reply");
		await d.requestClose();
		await expect(button("Retry")).toBeEnabled();
		await button("Review replies").click({ timeout: 1500 });
		const copy = win.getByLabel("Reply for Codex #1");
		await expect(copy).toHaveValue(text);
		await copy.press("Control+a");
		assert.equal(
			await copy.evaluate((el) =>
				el.value.slice(el.selectionStart, el.selectionEnd),
			),
			text,
		);
		await win.keyboard.press("Escape");
	} finally {
		chmodSync(d.profile, 0o700);
	}
	await d.retry();
	await release();
	await expect(win.locator("footer [role=alert]")).toHaveCount(0);
	externalChange(d, "restore");
	await expect(win.locator(".composer textarea")).toHaveValue(text);
	assert.ok(!daemon.calls.some((c) => c.method === "thread/queue/add"));
	await d.close();
	const reopened = await reopenTab(await d.launch());
	await expect(reopened.locator(".composer textarea")).toHaveValue(text);
	await d.close();
});

for (const loss of ["desktop", "receipt", "receipt followed by deletion"])
	test(`interrupted copy commits exact text before losing ${loss}`, async (t) => {
		const checkout = desktopCheckout(t);
		symlinkSync(resolve("target"), join(checkout, "target"));
		const preload = join(checkout, "desktop/preload.cjs");
		writeFileSync(
			preload,
			readFileSync(preload, "utf8").replace(
				'ipcRenderer.invoke("create", request)',
				`ipcRenderer.invoke("create", request).then(value=>{
				if(document.body.dataset.lost)return value;
				document.body.dataset.lost="yes";
				if("${loss}"==="desktop")return new Promise(()=>{});
				throw Error("Receipt lost");
			})`,
			),
		);
		const d = desktop(t, join(checkout, "desktop/main.cjs"));
		const db = seedTree(t, d.profile, d.database, [
			[1, "a", "A", "Local ✓", null],
		]);
		let win = await d.launch();
		await d.rows().first().click();
		await d.title().fill("Mine");
		fixtureRequest(d.home, d.database, {
			op: "save",
			page: { id: 1, title: "Remote", body: "Remote" },
		});
		const keep = async () => {
			await win.getByRole("button", { name: /Review drafts/ }).click();
			await win.getByRole("button", { name: "Keep as new node" }).click();
		};
		await keep();
		await expect(win.locator("body")).toHaveAttribute("data-lost", "yes");
		const rows = () =>
			db
				.prepare("SELECT title,body FROM pages ORDER BY id")
				.all()
				.map((r) => [r.title, r.body]);
		const expected = [
			["Remote", "Remote"],
			["Mine", "Local ✓"],
		];
		if (loss === "desktop") {
			await d.crash();
			win = await d.launch();
			await d.rows().first().click();
			// The old draft remains visible until the user repeats Keep.
			await expect(d.rows()).toHaveText(["Mine", "Mine"]);
			await win.evaluate(() => {
				document.body.dataset.lost = "yes";
			});
			await keep();
			await expect(d.rows()).toHaveText(["Remote", "Mine"]);
			await d.rows().last().click();
			await expect(d.body()).toHaveText("Local ✓");
		} else {
			await expect(win.locator("footer")).toContainText(
				"confirm node creation",
			);
			assert.deepEqual(rows(), expected);
			if (loss === "receipt followed by deletion") {
				const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
				const removed = fixtureRequest(d.home, d.database, {
					op: "change",
					treeVersion: tree.treeVersion,
					change: { kind: "delete", roots: [2], expected: [2] },
				});
				assert.equal(removed.status, "changed");
				await keep();
				assert.deepEqual(rows(), expected);
				await win.getByRole("button", { name: /Review drafts/ }).click();
				await expect(win.getByText(/previous copy changed/)).toBeVisible();
				await win.getByRole("button", { name: "Keep as new node" }).click();
				expected.push(["Mine", "Local ✓"]);
			} else {
				await keep();
			}
			await expect(
				win.getByRole("button", { name: /Review drafts/ }),
			).toHaveCount(0);
		}
		await d.saved();
		assert.deepEqual(rows(), expected);
		await d.close();
	});

test("restored inactive CRLF positions use editor offsets", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "A", "long\n".repeat(100), null],
		[2, "b", "B", "", null],
	]);
	await d.launch();
	await d.rows().first().click();
	await d.body().press("Control+End");
	await d.rows().last().click();
	await d.close();
	let win = await reopenTab(await d.launch(), 1);
	await expect(d.title()).toHaveValue("B");
	const body = "x\r\ny";
	fixtureRequest(d.home, d.database, {
		op: "save",
		page: { id: 1, title: "Updated", body },
	});
	await expect(d.rows().first()).toHaveText("Updated");
	await d.rows().first().click();
	await d.body().focus();
	await d.body().press("Shift+ArrowLeft");
	await expect
		.poll(() => win.evaluate(() => getSelection().toString()))
		.toBe("y");
	await d.close();
	assert.equal(
		db.prepare("SELECT body FROM pages WHERE id=1").get().body,
		body,
	);
	win = await reopenTab(await d.launch());
	await d.body().focus();
	await expect
		.poll(() => win.evaluate(() => getSelection().toString()))
		.toBe("y");
	await win.keyboard.insertText("!");
	await d.saved();
	assert.equal(
		db.prepare("SELECT body FROM pages WHERE id=1").get().body,
		"x\n!",
	);
	await d.close();
});

for (const restart of [false, true]) {
	test(`Core returns after a two-page outage with${restart ? "" : "out"} window death`, async (t) => {
		const d = desktop(t);
		const db = seedTree(t, d.profile, d.database, [
			[1, "a", "Atlas", "", null],
			[2, "b", "Notes", "", null],
		]);
		const files = () =>
			readdirSync(d.profile)
				.filter((name) => name.startsWith(".draft-"))
				.sort();
		let win = await d.launch();
		await d.rows().first().click();
		await d.title().fill("Quick save");
		await d.saved();
		assert.deepEqual(files(), []);
		await stopTrial(d.profile, restart ? "SIGKILL" : "SIGTERM");
		await expect(win.locator("footer")).toContainText("Reconnecting");
		await d.title().fill("Local ✓ ");
		await d.body().click();
		await win.keyboard.insertText("first\n  line 2\n");
		await d.rows().nth(1).click();
		await d.title().fill("Second λ");
		await expect(win.locator("footer")).toContainText("Not saved yet");
		await expect.poll(files).toEqual([".draft-1.json", ".draft-2.json"]);
		for (const file of files())
			assert.equal(statSync(join(d.profile, file)).mode & 0o777, 0o600);
		assert.equal(
			db.prepare("SELECT title FROM pages WHERE id=1").get().title,
			"Quick save",
		);
		await d.requestClose();
		await expect(d.title()).toBeEditable();
		await d.shot("reconnecting");
		if (restart) {
			await d.crash();
			win = await d.launch(d.profile, undefined, undefined, false);
			await expect(win.getByText("Opening nodes…")).toBeVisible();
			await expect(win.locator("footer")).not.toContainText("Saved");
		}
		trial(d.profile, d.home);
		if (restart) await d.rows().nth(1).click();
		await d.saved();
		assert.deepEqual(
			db
				.prepare("SELECT title,body FROM pages ORDER BY id")
				.all()
				.map(({ title, body }) => [title, body]),
			[
				["Local ✓ ", "first\n  line 2\n"],
				["Second λ", ""],
			],
		);
		await expect.poll(files).toEqual([]);
		await d.close();
	});
}

test("a close veto leaves pending edits visible while Core is down", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [[1, "a", "Saved", "", null]]);
	const win = await d.launch(d.profile, undefined, [560, 360]);
	await d.rows().first().click();
	await d.saved();
	await stopTrial(d.profile, "SIGTERM");
	const footer = win.locator("footer");
	await expect(footer).toContainText("Reconnecting");
	await expect(win.locator("#new-page")).toBeDisabled();
	await d.requestClose();
	await expect(footer.getByRole("alert")).toContainText("layout");
	await d.title().fill("Later");
	await expect(footer).toContainText("Not saved yet");
	await expect(footer.getByRole("button", { name: "Retry" })).toBeVisible();
	await d.shot("offline-layout");
	trial(d.profile, d.home);
	await expect
		.poll(() => db.prepare("SELECT title FROM pages").get().title)
		.toBe("Later");
	await d.retry();
	await d.saved();
	await d.close();
});

test("checkout owner follows a killed window and a rapid reopen preserves edits", async (t) => {
	const d = desktop(t, "desktop/dev.cjs");
	const open = () => d.launch(d.profile, undefined, undefined, false);
	await open();
	await d.create();
	await d.title().fill("First");
	await d.saved();
	const old = d.pid();
	assert.ok(old);
	// Hold the old owner until the next checkout window has started.
	process.kill(old, "SIGSTOP");
	try {
		await d.crash();
		await open();
	} finally {
		process.kill(old, "SIGCONT");
	}
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("First");
	assert.notEqual(d.pid(), old);
	await d.title().fill("Second");
	await d.close();
	await expect.poll(d.pid).toBeUndefined();

	// Status stops before the owner has drained and released its lock.
	execFileSync("flock", ["-w", "5", d.profile, "true"]);
	// A checkout alongside a separately started Core must leave it alone.
	await d.launch();
	await d.rows().first().click();
	const other = d.pid();
	assert.ok(other);
	await expect(d.title()).toHaveValue("Second");
	await d.close();
	assert.equal(d.pid(), other);
});

test("a newer draft survives losing both the earlier receipt and the window", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Initial", "Body ✓", null],
	]);
	const core = coreFixture(t, d);
	await core.startCore();
	await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("Initial");
	const stored = () =>
		db.prepare("SELECT title, revision FROM pages WHERE id=1").get();
	const initial = stored().revision;
	await core.holdReceipt("save", () => d.title().fill("First"));
	assert.equal(stored().title, "First");
	await d.title().fill("Latest λ ");
	const file = join(d.profile, ".draft-1.json");
	await expect
		.poll(() => existsSync(file) && JSON.parse(readFileSync(file)))
		.toMatchObject({
			submitted: { title: "First", body: "Body ✓" },
			latest: { id: 1, revision: initial, title: "Latest λ ", body: "Body ✓" },
		});
	await core.stopCore();
	await d.crash();
	await core.startCore();
	await d.launch();
	await d.rows().first().click();
	await d.saved();
	await expect(d.title()).toHaveValue("Latest λ ");
	assert.equal(stored().title, "Latest λ ");
	assert.equal(stored().revision, initial + 2);
	await expect.poll(() => existsSync(file)).toBe(false);
	await d.close();
});

test("a restored draft stays paused after deletion, crash and restore", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "Title", "", null]]);
	let win = await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toBeEditable();
	await stopTrial(d.profile);
	await d.title().fill("Local copy");
	await expect
		.poll(() => existsSync(join(d.profile, ".draft-1.json")))
		.toBe(true);
	externalChange(d, "delete");
	await expect(
		win.getByText("Review drafts", { exact: false }).first(),
	).toBeVisible();
	await expect
		.poll(
			() => JSON.parse(readFileSync(join(d.profile, ".draft-1.json"))).pause,
		)
		.toBe("review");
	await d.crash();
	externalChange(d, "restore");
	win = await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("Local copy");
	await expect(win.locator("footer")).toContainText("Autosave paused");
	await d.requestClose();
	await expect(d.title()).toBeEditable();
	const persisted = JSON.parse(
		execFileSync("target/debug/rig", [
			"page",
			"read",
			"1",
			"--profile",
			d.profile,
		]),
	);
	assert.equal(persisted.title, "Title");
	await d.crash();
});

test("Page history compares saved text and refuses a displaced preview", async (t) => {
	const {
		launch,
		profile,
		home,
		create,
		title,
		body,
		resize,
		shot,
		close,
		saved,
	} = sharedEditor(t);
	const win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	await title().fill("North pier");
	await title().press("Enter");
	await win.keyboard.insertText(
		"## Ferry crossing\n\nMeet at the north pier at 09:15.\nBring the printed tickets.\n\n## Return\n\nTake the 17:30 boat home.",
	);
	await saved();
	const page = (args, input = "") =>
		JSON.parse(
			execFileSync(
				resolve("target/debug/rig"),
				["node", ...args, "--profile", profile],
				{ input, env: { HOME: home } },
			),
		);
	page(
		[
			"write",
			"1",
			"--revision",
			String(page(["read", "1"]).revision),
			"--title",
			"Saturday crossing",
			"--reason",
			"Use the summer timetable",
		],
		"## Ferry crossing\n\nMeet at the north pier at 09:45.\nBring the printed tickets.\n\n## Return\n\nTake the 18:00 boat home.",
	);
	await expect(title()).toHaveValue("Saturday crossing");
	await shot("page-wide");
	await button("Preview").click();
	await expect(win.locator(".document-preview h3").first()).toHaveText(
		"Ferry crossing",
	);
	await button("Edit").click();
	await expect(body()).toContainText("09:45");
	await button("History").click();
	const dialog = win.getByRole("dialog");
	await expect(dialog.locator(".addition")).toContainText([
		"North pier",
		"09:15",
		"17:30",
	]);
	await shot("history-wide");
	await resize(640, 610);
	await shot("history-narrow");
	page(["append", "1"], "\nKeep this change.");
	await expect(dialog).toContainText("page changed");
	await expect(button("Bring back")).toHaveCount(0);
	await dialog.getByRole("button", { name: "Close" }).click();
	await expect(body()).toContainText("Keep this change.");
	await shot("page-narrow");
	await button("History").click();
	await dialog.getByRole("button", { name: /You · Edited/ }).click();
	await button("Bring back").click();
	await expect(title()).toHaveValue("North pier");
	await body().press("Control+z");
	await expect(body()).toContainText("09:15");
	await button("History").click();
	await button("Bring back").click();
	await expect(body()).toContainText("Keep this change.");
	await close();
});

test("Page history credits a verified agent, leaves working nodes alone and refuses a failed check", async (t) => {
	const d = await dispatchFixture(t);
	fixtureRequest(d.home, d.database, { op: "create", token: "second" });
	const key = crypto.randomUUID();
	const launch = (...nodes) =>
		d.invoke([
			"create",
			"--profile",
			d.profile,
			...nodes.flatMap((node) => ["--node", String(node)]),
			"--request-id",
			key,
		]);
	const agent = await launch(1, 2);
	const thread = d.daemon.threads.get(agent.threadId);
	thread.status.type = "active";
	const publish = (reason) =>
		new Promise((resolve) => {
			const child = execFile(
				join(process.cwd(), "target/debug/rig"),
				[
					"node",
					"create",
					"--profile",
					d.profile,
					...(reason ? ["--reason", reason] : []),
				],
				{
					cwd: thread.cwd,
					env: {
						HOME: d.home,
						CODEX_THREAD_ID: thread.id,
						CODEX_SESSION_ID: thread.id,
					},
					timeout: 10000,
				},
				(error, out) => resolve({ code: error?.code ?? 0, ...JSON.parse(out) }),
			);
			child.stdin.end("Tide tables");
		});
	assert.match((await publish()).error, /reason/);
	const ok = await publish("Publish tide times");
	assert.equal(ok.code, 0, JSON.stringify(ok));
	assert.equal(ok.id, 3);
	for (const targets of [[3], [1], [1, 2, 3]])
		assert.notEqual((await launch(...targets)).code, 0);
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
	const replay = await launch(2, 1);
	assert.equal(d.daemon.threads.size, 1);
	assert.equal(replay.threadId, agent.threadId, JSON.stringify(replay));
	thread.status.type = "idle";
	assert.match((await publish("Should fail")).error, /active/);
	d.inspect((db) => {
		assert.deepEqual(
			db
				.prepare("SELECT node FROM links WHERE rig=? ORDER BY node")
				.all(agent.id)
				.map((row) => row.node),
			[1, 2],
		);
		assert.equal(db.prepare("SELECT count(*) AS n FROM pages").get().n, 3);
		assert.equal(
			db.prepare("SELECT author_rig FROM page_history WHERE page=3").get()
				.author_rig,
			agent.id,
		);
	});
});

test("Open Journal recovers an agent edit without a turn or change notice", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const preload = join(checkout, "desktop/preload.cjs");
	writeFileSync(
		preload,
		readFileSync(preload, "utf8").replace(
			'ipcRenderer.on("change",',
			'ipcRenderer.on("dropped-change",',
		),
	);
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	const daemon = await sharedDaemon(t, d.home);
	await d.launch();
	await d.create();
	await d.title().fill("Sailing times");
	await d.saved();
	const { stdout } = await promisify(execFile)(
		resolve("target/debug/rig"),
		[
			"conversation",
			"create",
			"--profile",
			d.profile,
			"--page",
			"1",
			"--request-id",
			crypto.randomUUID(),
		],
		{ env: { HOME: d.home }, timeout: 8000 },
	);
	const agent = JSON.parse(stdout);
	const thread = daemon.threads.get(agent.threadId);
	thread.status.type = "active";
	await d.close();
	const view = await reopenTab(await d.launch());
	await view.locator(".session-open").click();
	await view.getByRole("button", { name: "Journal", exact: true }).click();
	await view.getByRole("button", { name: "Actions", exact: true }).click();
	await expect(view.locator(".timeline")).toContainText("On Sailing times #1");
	const response = await new Promise((done) => {
		const child = execFile(
			resolve("target/debug/rig"),
			[
				"page",
				"append",
				"1",
				"--profile",
				d.profile,
				"--reason",
				"Check the harbour",
			],
			{
				cwd: thread.cwd,
				env: {
					HOME: d.home,
					CODEX_SESSION_ID: thread.id,
					CODEX_THREAD_ID: thread.id,
				},
				timeout: 8000,
			},
			(error, out) => done({ code: error?.code ?? 0, out }),
		);
		child.stdin.end("Meet at the pier.");
	});
	assert.equal(response.code, 0, response.out);
	await stopTrial(d.profile, "SIGKILL");
	await expect(view.locator("footer")).toContainText("Reconnecting");
	trial(d.profile, d.home);
	await expect(view.locator(".page-edit")).toHaveCount(1, { timeout: 8000 });
	await view
		.locator(".page-edit")
		.filter({ hasText: "Edited Sailing times #1 · Check the harbour" })
		.click();
	await expect(view.getByRole("dialog").locator(".addition")).toHaveText(
		"Meet at the pier.",
	);
	await view.keyboard.press("Escape");
	await d.close();
});

test("Page history keeps the draft on failed flush and rereads a lost Bring back receipt", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const preload = join(checkout, "desktop/preload.cjs");
	writeFileSync(
		preload,
		readFileSync(preload, "utf8")
			.replace(
				'ipcRenderer.invoke("save", page)',
				'document.body.dataset.reject ? Promise.resolve("rejected") : ipcRenderer.invoke("save",page)',
			)
			.replace(
				'ipcRenderer.invoke("pageHistory", command)',
				`ipcRenderer.invoke("pageHistory", command).then(result=>{
 if(command.Revert){document.body.dataset.calls=(Number(document.body.dataset.calls||0)+1).toString(); throw Error("Lost");}
 return result;
 })`,
			),
	);
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Original", "Original body", null],
	]);
	const win = await d.launch();
	await win.locator("#page-1").click();
	await win.evaluate(() => {
		document.body.dataset.reject = "yes";
	});
	await d.title().fill("My draft");
	const history = win.getByRole("button", { name: "History", exact: true });
	await history.click();
	const dialog = win.getByRole("dialog");
	await expect(dialog).toContainText("resolve any draft");
	await win.keyboard.press("Escape");
	await expect(d.title()).toHaveValue("My draft");
	await win.evaluate(() => {
		delete document.body.dataset.reject;
	});
	await d.retry();
	await d.saved();
	await history.click();
	await dialog.getByRole("button", { name: "Bring back" }).click();
	await expect(dialog).toContainText("Could not confirm");
	await expect(win.locator("body")).toHaveAttribute("data-calls", "1");
	await win.keyboard.press("Escape");
	await expect(d.title()).toHaveValue("Original");
	await d.title().fill("Typo fixed");
	await d.saved();
	assert.deepEqual(
		db
			.prepare(
				"SELECT operation FROM page_history WHERE page=1 ORDER BY revision",
			)
			.all()
			.map((r) => r.operation),
		["baseline", "edit", "revert", "edit"],
	);
	await d.close();
});

test("Bookkeeper records a closed aside and survives fork compaction", async (t) => {
	const d = await dispatchFixture(t);
	const agent = await d.create();
	const thread = d.daemon.threads.get(agent.threadId);
	const turn = "01951395-4217-7000-8000-0123456789ab";
	thread.status = { type: "active", activeFlags: [] };
	thread.turns = [
		{
			id: turn,
			status: "inProgress",
			completedAt: null,
			items: [
				{
					id: "first",
					type: "userMessage",
					content: [{ type: "text", text: "Implement Claude support." }],
				},
				{
					id: "aside",
					startedAtMs: 1740000000123,
					type: "agentMessage",
					text: "Save account switching for later.",
					phase: "commentary",
				},
				{
					id: "return",
					type: "agentMessage",
					text: "Back to Claude.",
					phase: "commentary",
				},
			],
		},
	];
	writeFileSync(thread.path, "{}");
	const publish = execFile(
		join(process.cwd(), "target/debug/rig"),
		[
			"node",
			"create",
			"--profile",
			d.profile,
			"--reason",
			"Save account switching",
		],
		{
			cwd: thread.cwd,
			env: {
				HOME: d.home,
				CODEX_THREAD_ID: thread.id,
				CODEX_SESSION_ID: thread.id,
			},
		},
	);
	publish.stdin.end("Account switching");
	assert.equal(await new Promise((resolve) => publish.on("exit", resolve)), 0);
	const fork = crypto.randomUUID();
	const audit = crypto.randomUUID();
	d.daemon.fork = (params, send) => {
		assert.equal(params.threadId, thread.id);
		assert.equal(params.config.model_auto_compact_token_limit, 258400);
		assert.equal(params.ephemeral, true);
		send({ thread: { id: fork, ephemeral: true }, model: "test" });
	};
	const story = {
		title: "Account switching deferred",
		body: "Saved account switching for later to focus on Claude support.",
	};
	d.daemon.start = (params, send) => {
		assert.equal(params.threadId, fork);
		assert.match(params.input[0].text, /Save account switching for later/);
		const evidence = JSON.parse(params.input[0].text.split("\n").at(-1));
		assert.equal(evidence.storyStart, 0);
		assert.deepEqual(evidence.messages[1], [
			1,
			`${turn}/aside`,
			"assistant",
			"Save account switching for later.",
		]);
		send({ turn: { id: audit } });
		const common = { threadId: fork, turnId: audit };
		d.daemon.notify("item/started", {
			...common,
			item: { type: "contextCompaction" },
		});
		const answer = {
			stories: [{ first: 1, ...story }],
			changes: [
				{
					node: 2,
					action: "visit",
					first: 1,
					last: 1,
					status: "Deferred",
					reason: "Discussed switching accounts",
				},
			],
		};
		d.daemon.notify("item/completed", {
			...common,
			item: { type: "agentMessage", text: JSON.stringify(answer) },
		});
		d.daemon.notify("turn/completed", {
			threadId: fork,
			turn: { id: audit, status: "completed" },
		});
	};
	await stopTrial(d.profile);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const query = (sql) => d.inspect((db) => db.prepare(sql).get());
	await expect.poll(() => query("SELECT turn FROM see")?.turn).toBe(turn);
	d.daemon.notify("thread/tokenUsage/updated", {
		threadId: thread.id,
		tokenUsage: { modelContextWindow: 258400 },
	});
	const trigger = () =>
		d.daemon.notify("item/started", {
			threadId: thread.id,
			item: { type: "contextCompaction" },
		});
	trigger();
	const latest = () =>
		query("SELECT outcome,metrics FROM book_log ORDER BY id DESC LIMIT 1");
	await expect.poll(latest).toBeTruthy();
	assert.equal(latest().outcome, "applied", latest().metrics);
	assert.equal(JSON.parse(latest().metrics).compacted, true);
	const snapshot = fixtureRequest(d.home, d.database, {
		op: "journal",
		rig: query("SELECT rig FROM bookkeeping").rig,
	});
	assert.deepEqual(snapshot.stories, [
		{ ...story, turn, item: "aside", at: 1740000000123 },
	]);
	assert.equal(query("SELECT node FROM current_links").node, 1);
	assert.equal(query("SELECT count(*) n FROM current_links").n, 1);
	assert.equal(
		query("SELECT line FROM node_status WHERE node=2").line,
		"Deferred",
	);
	assert.equal(
		query(
			"SELECT first_item FROM links WHERE node=2 AND ended IS NOT NULL AND last_item='aside'",
		).first_item,
		"aside",
	);
	trigger();
	await expect.poll(() => latest().outcome).toBe("unchanged");
	assert.equal(
		d.daemon.calls.filter((c) => c.method === "thread/fork").length,
		1,
	);
	await stopTrial(d.profile);
});
