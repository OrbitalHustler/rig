import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import {
	childOf,
	desktop,
	fixtureDatabase,
	savedTabs,
	seedChat,
	sharedDaemon,
	waitingForLock,
} from "./fixture-pages.mjs";

test("only a missing Codex listener authorizes picker startup", async (t) => {
	const { home, launch, create, shot } = desktop(t);
	const root = join(home, ".codex");
	const control = join(root, "app-server-control");
	const socket = join(control, "app-server-control.sock");
	const bin = join(home, ".local/bin");
	const starts = join(home, "starts");
	mkdirSync(control, { recursive: true });
	symlinkSync(join(home, "gone"), socket);
	const win = await launch();
	await create();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	const retry = () => click("Try again");
	await click("Link existing Codex");
	await expect(win.getByText(/Cannot run Codex/)).toBeVisible();
	assert.equal(existsSync(bin), false);
	await shot("missing-daemon");
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "codex"),
		'#!/bin/sh\necho "$@" >> "$HOME/starts"\necho private-error >&2\nexit 1\n',
		{ mode: 0o700 },
	);
	const managed = join(root, "app-server-daemon");
	mkdirSync(managed);
	const record = join(managed, "daemon.pid");
	const bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
	const startTicks = Number(
		readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[19],
	);
	const publish = (boot) =>
		writeFileSync(
			record,
			JSON.stringify({
				pid: process.pid,
				processIdentity: { bootId: boot, startTicks },
			}),
		);
	publish(bootId);
	await retry();
	await expect(win.getByText(/may still be running/)).toBeVisible({
		timeout: 7000,
	});
	rmSync(socket);
	writeFileSync(socket, "occupied");
	await retry();
	await expect(win.getByText(/Cannot reach the shared/)).toBeVisible();
	assert.equal(readFileSync(socket, "utf8"), "occupied");
	assert.equal(existsSync(starts), false);
	rmSync(socket);
	symlinkSync(join(home, "gone"), socket);
	publish(crypto.randomUUID());
	await retry();
	await expect(win.getByText(/systemd user manager/)).toBeVisible();
	await expect(win.getByText(/private-error/)).toHaveCount(0);
	await shot("missing-user-manager");
	assert.equal(existsSync(starts), false);

	// An incomplete PID record only allows waiting for the listener.
	writeFileSync(record, "");
	await retry();
	await expect(win.getByText(/may still be running/)).toBeVisible({
		timeout: 7000,
	});
	rmSync(socket);
	await retry();
	await expect(win.getByText(/Loading conversations/)).toBeVisible();
	const daemon = await sharedDaemon(t, home);
	await expect(win.getByText(/No saved Codex/)).toBeVisible();
	await win.keyboard.press("Escape");
	daemon.fault = "home";
	await click("Link existing Codex");
	await expect(win.getByText(/Could not verify the shared/)).toBeVisible();
	daemon.fault = "";
	await retry();
	await expect(win.getByText(/No saved Codex/)).toBeVisible();
	assert.equal(existsSync(starts), false);
});

test("interrupt veto keeps a rejected draft editable until retry and normal close", async (t) => {
	const { launch, create, title, interrupt, database, retry, saved, close } =
		desktop(t);
	const win = await launch();
	await create();
	await expect(title()).toBeVisible();
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	db.exec("BEGIN IMMEDIATE");
	await title().fill("Before interrupt");
	interrupt();
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	db.exec("ROLLBACK");
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(title()).toHaveValue("Before interrupt");
	assert.equal(db.prepare("SELECT count(*) AS n FROM frame").get().n, 0);
	db.exec("DROP TRIGGER reject_save");
	await title().fill("Recovered");
	await retry();
	await saved();
	await close();
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Recovered");
	assert.ok(db.prepare("SELECT layout FROM frame").get());
});

for (const { scenario, recovery, send, stalled } of [
	{ scenario: "during layout save" },
	{ scenario: "after save veto and retry", recovery: true },
	{ scenario: "with an edit and send", send: true },
	{ scenario: "with a stalled sender", send: true, stalled: true },
]) {
	test(`terminal Ctrl+C drains delayed storage ${scenario}`, async (t) => {
		const home = mkdtempSync(join(tmpdir(), "rig-tty-"));
		const profile = join(home, "profile");
		// mise terminates its task on a second Ctrl+C. Exercise recovery
		// with the same desktop command directly in the controlling terminal.
		const launch = recovery
			? "node_modules/electron/dist/electron desktop/dev.cjs"
			: "mise run --skip-tools --skip-deps desktop --";
		const terminal = spawn(
			"script",
			[
				"-qefc",
				`exec ${launch} --ozone-platform=headless --disable-gpu --remote-debugging-port=0`,
				"/dev/null",
			],
			{
				env: {
					HOME: home,
					PATH: process.env.PATH,
					SHELL: "/bin/sh",
					MISE_CEILING_PATHS: resolve(".."),
					MISE_TRUSTED_CONFIG_PATHS: process.cwd(),
					MISE_OFFLINE: "true",
					RIG_PROFILE_DIR: profile,
				},
			},
		);
		const exited = once(terminal, "close");
		let output = "";
		for (const stream of [terminal.stdout, terminal.stderr])
			stream.on("data", (chunk) => {
				output += chunk;
			});
		let storage, electron, db;
		t.after(async () => {
			db?.close();
			for (const pid of [storage, electron]) {
				if (pid && existsSync(`/proc/${pid}`)) process.kill(pid, "SIGKILL");
			}
			terminal.kill();
			await exited;
			rmSync(home, { recursive: true, force: true });
		});
		const endpoint = () =>
			output.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1];
		await expect.poll(endpoint).toBeTruthy();
		const browser = await chromium.connectOverCDP(endpoint(), {
			timeout: 5000,
		});
		const session = await browser.newBrowserCDPSession();
		const { processInfo } = await session.send("SystemInfo.getProcessInfo");
		electron = processInfo.find((p) => p.type === "browser").id;
		const context = browser.contexts()[0];
		const win =
			context.pages()[0] ??
			(await context.waitForEvent("page", { timeout: 5000 }));
		win.setDefaultTimeout(5000);
		await win.getByRole("button", { name: "New node" }).first().click();
		const title = win.getByRole("textbox", { name: "Node title" });
		await expect(title).toBeEditable();
		db = fixtureDatabase(join(profile, "pages.sqlite"));
		storage = childOf(electron);
		assert.ok(storage);
		assert.equal(
			readFileSync(`/proc/${storage}/cmdline`, "utf8").split("\0")[3],
			profile,
		);
		async function interrupt() {
			terminal.stdin.write("\x03");
			await expect(win.getByRole("navigation")).toHaveAttribute(
				"aria-busy",
				"true",
			);
		}
		if (recovery) {
			db.exec(
				"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
			);
			db.exec("BEGIN IMMEDIATE");
			await title.fill("Rejected");
			await interrupt();
			db.exec("ROLLBACK");
			await expect(win.getByRole("alert")).toContainText("save");
			await expect(title).toHaveValue("Rejected");
			await expect(title).toBeEditable();
			assert.equal(db.prepare("SELECT count(*) AS n FROM frame").get().n, 0);
			db.exec("DROP TRIGGER reject_save");
			await win.getByRole("button", { name: "Retry", exact: true }).click();
			await expect(win.getByRole("status")).toHaveText("Saved");
			assert.equal(
				db.prepare("SELECT title FROM pages").get().title,
				"Rejected",
			);
		}
		let finish;
		const adds = [];
		if (send) {
			await win.setViewportSize({ width: 1120, height: 760 });
			const daemon = await sharedDaemon(t, home);
			daemon.add = (params, reply) => {
				adds.push(params);
				finish = () =>
					reply({ queuedSubmission: { ...params, id: "accepted" } });
			};
			const button = (name) => win.getByRole("button", { name, exact: true });
			await seedChat(win, "codex");
			await win
				.getByRole("group", { name: "Codex #1", exact: true })
				.locator(".session-open")
				.click();
			await expect(win.getByText("No messages yet")).toBeVisible();
			await win.getByRole("textbox", { name: "Message" }).fill("Check this");
			await button("When it has time").click();
			await button("Send").click();
			await expect.poll(() => !!finish).toBe(true);
			await expect(win.locator(".outgoing")).toContainText("Sending");
			const { rig, session } = db
				.prepare("SELECT rig,session FROM conversations")
				.get();
			assert.equal(adds[0].threadId, session);
			assert.deepEqual(adds[0].input, [{ type: "text", text: "Check this" }]);
			assert.equal(
				db.prepare("SELECT client FROM attempt WHERE rig=?").get(rig).client,
				adds[0].clientUserMessageId,
			);
		}
		if (recovery) db.exec("BEGIN IMMEDIATE");
		else process.kill(storage, "SIGSTOP");
		if (send || recovery) await title.fill("Before interrupt");
		// Hold the write until the renderer has entered the close handshake.
		await interrupt();

		if (recovery) db.exec("ROLLBACK");
		else process.kill(storage, "SIGCONT");
		if (send && !stalled) finish();
		// mise reports a terminal interrupt as 130.
		await expect
			.poll(() => terminal.exitCode, {
				timeout: stalled && send ? 20000 : 6000,
			})
			.toBe(recovery ? 0 : 130);
		await exited;
		// Inspect the durable result even when the window and Core exited together.
		if (send) assert.equal(adds.length, 1);
		assert.doesNotMatch(output, /Page storage stopped/);
		for (const pid of [electron, storage])
			await expect.poll(() => existsSync(`/proc/${pid}`)).toBe(false);
		const page = db.prepare("SELECT id, title FROM pages").get();
		if (send || recovery) assert.equal(page.title, "Before interrupt");
		assert.deepEqual(savedTabs(db), {
			tabs: [page.id],
			selected: page.id,
			collapsed: [],
		});
	});
}

test("close drains an edit behind a failed background read", async (t) => {
	const { launch, create, database, pid, title, close, saved } = desktop(t);
	const win = await launch();
	await create();
	await saved();
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec("BEGIN EXCLUSIVE");
	const poll = win.evaluate(() => window.pages.snapshot());
	await waitingForLock(pid());
	await title().fill("Still saving");
	const closing = close();
	assert.equal(await poll, undefined);
	db.exec("ROLLBACK");
	await closing;
	assert.equal(
		db.prepare("SELECT title FROM pages").get().title,
		"Still saving",
	);
});
