import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	assignmentTurn,
	busyConversation,
	coreFixture,
	desktop,
	dispatchFixture,
	fixtureDatabase,
	fixtureRequest,
	fixtures,
	secondWindow,
	seedChat,
	sharedDaemon,
	stopTrial,
} from "./fixture-pages.mjs";

test("Edit takes the composer in the initiating window", async (t) => {
	const { d, win, later, field } = await busyConversation(t);
	await later("Original");
	await field.fill("Parked");
	await win.keyboard.press("Control+Shift+n");
	const other = await secondWindow(d);
	await other.locator("#page-1").click();
	await other.locator(".session-open").click();
	const button = (name) => other.getByRole("button", { name, exact: true });
	const input = other.getByRole("textbox", { name: "Message" });
	for (const action of ["Cancel edit", "Save changes"]) {
		await button("Edit").click();
		await expect(input).toBeFocused();
		await expect(input).toBeEditable();
		await input.fill("Revised");
		await button(action).click();
		await expect(input).toHaveValue("Parked");
		await expect(input).toBeEditable();
		await expect(win.locator(".outgoing")).toContainText(
			action === "Cancel edit" ? "Original" : "Revised",
		);
	}
	await d.close();
});

test("Edit keeps waiting order and preserves a draft when delivery wins", async (t) => {
	const { d, win, later, field, daemon, end } = await busyConversation(t);
	const button = (name) => win.getByRole("button", { name, exact: true });
	await later("Check the dock");
	await later("Confirm the route");
	await field.fill("My next message");
	await button("Edit").first().click();
	await expect(field).toHaveValue("Check the dock");
	await field.fill("Check the north dock");
	await d.shot("editing");
	await d.resize(560, 480);
	await d.shot("editing-small");
	await button("Save changes").click();
	await expect(field).toHaveValue("My next message");
	await expect(win.locator(".outgoing").first()).toContainText(
		"Check the north dock",
	);
	await button("Edit").last().click();
	await field.fill("Keep this revision");
	daemon.add = (p, reply) =>
		reply({ queuedSubmission: { ...p, id: "waiting" } });
	end({ completedAt: Math.floor(Date.now() / 1000) });
	await expect(button("Append to draft")).toBeVisible();
	await expect(field).toHaveValue("Keep this revision");
	await d.shot("claimed-small");
	await field.press("Enter");
	const append = button("Append to draft");
	const box = await append.boundingBox();
	await append.dblclick({ position: { x: box.width - 8, y: box.height / 2 } });
	await expect(field).toHaveValue("My next message\n\nKeep this revision");
	const sends = daemon.calls.filter((c) => c.method === "thread/queue/add");
	assert.equal(sends.length, 1);
	assert.match(
		sends[0].params.input[0].text,
		/Check the north dock[\s\S]*Confirm the route/,
	);
	await d.close();
});

test("Remove speaks in both windows and a second click cannot remove the next message", async (t) => {
	const { d, win, later, field, daemon } = await busyConversation(t);
	await later("First note");
	await later("Other note");
	await win.keyboard.press("Control+Shift+n");
	const other = await secondWindow(d);
	await other.locator("#page-1").click();
	await other.locator(".session-open").click();
	await expect(other.locator(".write-box .edit-here")).toBeVisible();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	db.exec(
		"CREATE TRIGGER full BEFORE UPDATE OF closed ON team_mail BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	const remove = other.locator(".outgoing .remove-queued");
	await remove.first().click();
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("Couldn’t remove");
	await field.fill("The next draft");
	await expect
		.poll(() => db.prepare("SELECT text FROM draft").get()?.text)
		.toBe("The next draft");
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("Couldn’t remove");
	db.exec("DROP TRIGGER full");
	const rect = await remove.first().boundingBox();
	await other.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
	await expect(remove).toHaveCount(1);
	await expect(win.locator(".outgoing")).toContainText("Other note");
	await other.mouse.down({ clickCount: 2 });
	await other.mouse.up({ clickCount: 2 });
	await expect(remove).toBeEnabled();
	await remove.press("Space");
	await expect(remove).toHaveCount(0);
	await expect(field).toHaveValue("The next draft");
	assert.ok(!daemon.calls.some((c) => c.method === "thread/queue/add"));
	await d.close();
});

test("both windows keep the rejected Remove warning through the next draft save", async (t) => {
	const { d, win, field, daemon, later, end } = await busyConversation(t);
	await later("About to leave");
	await win.keyboard.press("Control+Shift+n");
	const other = await secondWindow(d);
	await other.locator("#page-1").click();
	await other.locator(".session-open").click();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	// Hold the editor lane until Core claims the message for the idle worker.
	await win.evaluate((rig) => {
		const gate = Promise.withResolvers();
		window.release = gate.resolve;
		window.rigWriting.for(rig).enqueue(() => gate.promise);
	}, db.prepare("SELECT rig FROM conversations").get().rig);
	const remove = other.locator(".outgoing .remove-queued");
	await remove.click();
	await expect(remove).toBeDisabled();
	daemon.add = (p, reply) =>
		reply({ queuedSubmission: { ...p, id: "already-sent" } });
	end();
	await expect
		.poll(() => db.prepare("SELECT client FROM team_mail").get().client)
		.not.toBeNull();
	await win.evaluate(() => window.release());
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("already left Rig");
	await field.fill("The next draft");
	await expect
		.poll(() => db.prepare("SELECT text FROM draft").get()?.text)
		.toBe("The next draft");
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("already left Rig");
	await d.close();
});

test("Resume reopens a usage-limited chat with waiting words", async (t) => {
	const { d, win, daemon, later, end } = await busyConversation(t);
	await later("After the limit");
	const resume = win.getByRole("button", { name: "Resume", exact: true });
	end({ status: "failed", error: { codexErrorInfo: "usageLimitExceeded" } });
	await expect(resume).toBeEnabled();
	await expect(win.locator(".write-box")).toContainText("1 message waits");
	const adds = () =>
		daemon.calls.filter((c) => c.method === "thread/queue/add");
	assert.equal(adds().length, 0);
	daemon.start = (p, reply) => {
		const thread = daemon.threads.get(p.threadId);
		const next = assignmentTurn(p.clientUserMessageId, p.input[0].text);
		thread.turns.push(next);
		reply({ turn: next });
		daemon.changed(thread);
	};
	daemon.add = (p, reply) =>
		reply({ queuedSubmission: { ...p, id: "after-limit" } });
	await resume.click();
	await expect.poll(() => adds().length).toBe(1);
	assert.equal(adds()[0].params.input[0].text, "After the limit");
	await d.close();
	assert.equal(adds().length, 1);
});

test("only Send anyway retries a full generated batch and preserves the next draft", async (t) => {
	const { d, daemon, later, end, field } = await busyConversation(t);
	const first = "a".repeat(32768),
		last = "b".repeat(32768);
	await later(first);
	await later(last);
	await field.fill("New text");
	const tries = [];
	daemon.add = (p, reply, drop) => {
		tries.push(p);
		if (tries.length === 1) return drop();
		reply({ queuedSubmission: { ...p, id: "accepted" } });
	};
	end();
	await expect.poll(() => tries.length).toBe(1);
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const again = await d.launch();
	await again.locator(".db-name a").first().click();
	const next = again.getByRole("textbox", { name: "Message" });
	await expect(next).toHaveValue("New text");
	await again.getByRole("button", { name: "Send again" }).click();
	assert.equal(tries.length, 1);
	await again.getByRole("button", { name: "Send anyway" }).click();
	await expect.poll(() => tries.length).toBe(2);
	assert.notEqual(tries[0].clientUserMessageId, tries[1].clientUserMessageId);
	assert.deepEqual(tries[0].input, tries[1].input);
	assert.ok(
		tries[1].input[0].text.includes(first) &&
			tries[1].input[0].text.endsWith(last),
	);
	await expect(next).toHaveValue("New text");
	await d.close();
	assert.equal(tries.length, 2);
});

test("deferred words survive a Core and window restart and pass Pause wakes at idle", async (t) => {
	const {
		d,
		win: initial,
		daemon,
		start,
		later,
		end,
	} = await busyConversation(t);
	let win = initial;
	const button = (name) => win.getByRole("button", { name, exact: true });
	const text = "  Keep the trace.\nTry one change. ✓\n";
	const pending = () => win.locator(".read-message .remove-queued");
	await later(text);
	const field = () => win.getByRole("textbox", { name: "Message" });
	await field().fill("A new draft");
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	start();
	win = await d.launch();
	await expect(button("Resume wakes")).toBeVisible();
	await win.locator(".db-name a").first().click();
	await expect(field()).toHaveValue("A new draft");
	await expect(pending()).toBeVisible();
	await expect(win.locator(".outgoing")).toContainText(
		"Goes when it has time, while Rig is open",
	);
	const added = () =>
		daemon.calls.filter((c) => c.method === "thread/queue/add");
	assert.equal(added().length, 0);
	daemon.add = (params, reply) =>
		reply({ queuedSubmission: { ...params, id: "accepted" } });
	end();
	await expect.poll(() => added().length).toBe(1);
	await expect(
		win.getByText("Goes when it has time, while Rig is open"),
	).toHaveCount(0);
	await expect(win.locator(".outgoing")).toContainText("Queued");
	await expect(pending()).toBeVisible();
	await expect(field()).toHaveValue("A new draft");
	await d.close();
	assert.equal(added().length, 1);
	assert.deepEqual(added()[0].params.input, [{ type: "text", text }]);
});

test("Core refuses an unsaved deferred message without clearing the editor or calling Codex", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	await d.create();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	db.exec(
		"CREATE TRIGGER reject_claim BEFORE INSERT ON team_mail BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	const field = win.getByRole("textbox", { name: "Message" });
	await field.fill("save first");
	await button("When it has time").click();
	await button("Send").click();
	await expect(win.locator(".composer")).toContainText("Not sent");
	await expect(field).toHaveValue("save first");
	await d.close();
	assert.equal(db.prepare("SELECT text FROM draft").get().text, "save first");
	assert.ok(!daemon.calls.some((c) => c.method === "thread/queue/add"));
});

test("CLI releases storage before a stalled provider read online and offline", async (t) => {
	const d = await dispatchFixture(t);
	const { daemon, profile, database, home, invoke } = d;
	const a = await d.create(),
		b = await d.create();
	const source = daemon.threads.get(a.threadId);
	source.status.type = "active";
	const core = coreFixture(t, d);
	for (const online of [false, true]) {
		if (online) await core.startCore();
		else await stopTrial(profile);
		chmodSync(database, 0o400);
		const { stdout } = await promisify(execFile)(
			resolve("target/debug/rig"),
			["whoami"],
			{
				cwd: source.cwd,
				env: {
					HOME: home,
					CODEX_THREAD_ID: source.id,
					CODEX_SESSION_ID: source.id,
				},
				timeout: 5000,
			},
		);
		const identity = JSON.parse(stdout);
		assert.equal(identity.id, a.id);
		let release;
		daemon.onMetadata = (thread, send) => {
			if (thread.id !== source.id) return false;
			release = () => send({ thread });
			return true;
		};
		const first = invoke(["read", a.id, "--profile", profile]);
		await expect.poll(() => typeof release).toBe("function");
		try {
			if (!online) execFileSync("flock", ["-n", profile, "true"]);
			assert.equal(
				(await invoke(["status", b.id, "--profile", profile])).code,
				0,
			);
			assert.equal(
				(await invoke(["list", "--profile", profile])).conversations.length,
				2,
			);
			chmodSync(database, 0o600);
			const title = online ? "online" : "offline";
			assert.equal(
				fixtureRequest(home, database, {
					op: "save",
					page: { id: 1, title, body: "editing" },
				}).title,
				title,
			);
			assert.equal(
				core.db.prepare("SELECT title FROM pages WHERE id=1").get().title,
				title,
			);
		} finally {
			release();
		}
		assert.equal((await first).code, 0);
		daemon.onMetadata = undefined;
	}
});

test("lost binding receipt stops dispatch, buffered binding survives Core exit", async (t) => {
	const d = await dispatchFixture(t);
	const worker = await d.create();
	const core = coreFixture(t, d);
	await core.startCore();
	const sent = () =>
		d.daemon.calls.some((c) => c.method === "thread/queue/add");
	let result;
	await core.cut(
		"binding",
		() => {
			result = d.invoke([
				"send",
				worker.id,
				"--profile",
				d.profile,
				"--client-id",
				crypto.randomUUID(),
			]);
		},
		() => !sent(),
	);
	assert.equal((await result).code, 1);
	assert.equal(sent(), false);
	assert.equal(
		core.db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		0,
	);
	await core.startCore();
	await core.buffered(
		"binding",
		() => {
			result = d.invoke(["status", worker.id, "--profile", d.profile]);
		},
		() => d.pid,
	);
	assert.equal((await result).code, 0);
	core.noReplay();
});

test("CLI creates once per request with zero or multiple initial links", async (t) => {
	const { home, database, profile, daemon, invoke, inspect } =
		await dispatchFixture(t);
	fixtureRequest(home, database, { op: "create", token: "second" });
	const create = (id, ...args) =>
		invoke(["create", "--profile", profile, ...args, "--request-id", id]);
	const a = crypto.randomUUID(),
		b = crypto.randomUUID();
	const empty = await create(a);
	assert.equal(empty.code, 0);
	assert.deepEqual(empty.nodes, []);
	assert.ok(!("page" in empty));
	assert.deepEqual(await create(a), empty);
	assert.equal((await create(b, "--node", "1", "--node", "3")).code, 1);
	assert.ok(!existsSync(join(profile, "conversations", b)));
	const both = await create(b, "--node", "2", "--node", "1", "--node", "2");
	assert.equal(both.code, 0);
	assert.deepEqual(both.nodes, [1, 2]);
	assert.ok(!("page" in both));
	assert.deepEqual(await create(b, "--page", "1", "--node", "2"), both);
	for (const key of [a, b]) {
		const conflict = await create(key, "--node", "1");
		assert.equal(conflict.code, 1);
		assert.match(conflict.error, /different set of pages/);
	}
	assert.deepEqual(
		inspect((db) =>
			db
				.prepare("SELECT node FROM links WHERE rig=? ORDER BY node")
				.all(b)
				.map((r) => r.node),
		),
		[1, 2],
	);
	for (const { id, threadId } of [empty, both])
		assert.equal(
			daemon.threads.get(threadId).cwd,
			join(profile, "conversations", id),
		);
	assert.equal(daemon.threads.size, 2);
});

test("CLI checks creation input before preparing or replaying a launch", async (t) => {
	const { daemon, profile, invoke, inspect } = await dispatchFixture(t);
	const key = "aaaaaaaa-1111-2222-3333-444444444444";
	const create = (id, name) =>
		invoke([
			"create",
			"--profile",
			profile,
			"--page",
			"1",
			"--request-id",
			id,
			"--name",
			name,
		]);
	const label = `${"界".repeat(93)}  é`;
	for (const bad of [" ", "\ta", "b\u2028", "a\u2066", `${label}x`])
		assert.equal((await create(key, bad)).code, 1);
	assert.equal((await create(key.toUpperCase(), "Valid")).code, 1);
	assert.equal(daemon.calls.length, 0);
	assert.ok(!existsSync(join(profile, "conversations")));
	const first = await create(key, `\u3000${label}\u00a0`);
	assert.equal(first.code, 0);
	const calls = daemon.calls.length;
	assert.equal((await create(key, "a\nb")).code, 1);
	assert.equal(daemon.calls.length, calls);
	assert.deepEqual(await create(key, "Changed"), first);
	assert.equal(
		inspect(
			(db) => db.prepare("SELECT name FROM conversation_names").get().name,
		),
		label,
	);
});

test("a missing imported workspace allows receipt replay but refuses new terminal mail", async (t) => {
	const d = await dispatchFixture(t);
	const worker = await d.create();
	const cwd = join(d.home, "external");
	mkdirSync(cwd);
	d.inspect((db) => {
		db.prepare("INSERT INTO codex_imports VALUES(?)").run(worker.id);
		db.prepare("UPDATE conversations SET cwd=? WHERE rig=?").run(
			cwd,
			worker.id,
		);
		db.exec("UPDATE team_control SET paused=1");
	});
	const send = (client) =>
		d.invoke([
			"send",
			worker.id,
			"--profile",
			d.profile,
			"--client-id",
			client,
		]);
	const key = crypto.randomUUID();
	const receipt = await send(key);
	assert.equal(receipt.accepted, true, JSON.stringify(receipt));
	renameSync(cwd, join(d.home, "archived"));
	assert.deepEqual(await send(key), receipt);
	const refused = await send(crypto.randomUUID());
	assert.equal(refused.code, 1);
	assert.match(refused.error, /working directory/i);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		1,
	);
});
