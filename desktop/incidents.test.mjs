import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { _electron, expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";

test("desktop incidents survive crashes, veto, acknowledgement and restart", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-incidents-"));
	const profile = join(home, "profile");
	const folder = join(profile, "logs");
	const log = join(folder, "desktop.log");
	const rows = () =>
		readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
	const options = {
		executablePath: resolve("node_modules/electron/dist/electron"),
		args: ["--ozone-platform=headless", "--disable-gpu", "desktop/main.cjs"],
		env: {
			HOME: home,
			PATH: `${home}:${process.env.PATH}`,
			RIG_PROFILE_DIR: profile,
		},
		chromiumSandbox: true,
		timeout: 10000,
	};
	const owner = serve(profile, { HOME: home });
	let app, win, proc;
	t.after(async () => {
		if (proc && proc.exitCode === null && !proc.signalCode) {
			const gone = once(proc, "exit");
			proc.kill("SIGKILL");
			await gone;
		}
		await owner.stop();
		rmSync(home, { recursive: true, force: true });
	});
	const button = (name) => win.getByRole("button", { name, exact: true });
	async function launch(ready = true) {
		app = await _electron.launch(options);
		proc = app.process();

		win = await app.firstWindow();
		win.setDefaultTimeout(5000);
		if (!ready) return;
		await expect(win.locator("#new-page")).toBeEnabled();
		await expect.poll(() => rows().at(-1)?.event).toBe("ready");
	}
	const requestClose = () =>
		app.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows()[0].close(),
		);
	async function end(mode) {
		const gone = once(proc, "exit", { signal: AbortSignal.timeout(8000) });
		if (mode === "renderer")
			await app.evaluate(({ BrowserWindow }) =>
				process.kill(
					BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),
					"SIGKILL",
				),
			);
		else if (mode === "main") proc.kill("SIGKILL");
		else await requestClose();
		const [code, signal] = await gone;
		if (mode === "main") assert.equal(signal, "SIGKILL");
		else assert.equal(code, mode === "renderer" ? 1 : 0);
	}
	await launch();
	await win.locator("#new-page").click();
	const text = "private note should not be logged";
	await win.getByLabel("Node title").fill(text);
	await expect(win.locator("footer output")).toHaveText("Saved");
	await promisify(execFile)(options.executablePath, options.args, {
		env: options.env,
		timeout: 6000,
	});
	assert.deepEqual(
		rows().map((row) => row.event),
		["start", "ready"],
	);
	await end("renderer");
	assert.deepEqual(
		rows().map((row) => row.event),
		["start", "ready", "failed"],
	);
	const busy = new DatabaseSync(join(profile, "pages.sqlite"));
	busy.exec("BEGIN EXCLUSIVE");
	try {
		await launch(false);
		await expect(win.locator("footer")).toContainText("open pages", {
			timeout: 8000,
		});
		await button("1 incident").click();
		await expect(win.locator(".incidents section")).toContainText(
			"Recovery unconfirmed",
		);
		assert.equal(rows().at(-1).event, "start");
		await button("1 incident").click();
	} finally {
		busy.exec("ROLLBACK");
		busy.close();
	}
	await win.locator("footer").getByRole("button", { name: "Retry" }).click();
	await expect(win.locator("#new-page")).toBeEnabled();
	await button("1 incident").click();
	const panel = win.getByRole("region", { name: "Incidents" });
	await expect(panel).toContainText("Renderer stopped unexpectedly");
	await expect(panel).toContainText("desktop.log");
	await expect(panel).toContainText("Recovered");
	await win.keyboard.press("Escape");
	await expect(button("1 incident")).toBeFocused();
	await end("main");
	await launch();
	await win.locator("#page-1").click();
	await button("2 incidents").click();
	await expect(win.locator(".incidents section")).toContainText(
		"Previous run ended without confirmation",
	);
	await expect(win.locator(".incident-folder")).toContainText(folder);
	// A new Core failure must not steal focus or change which item gets dismissed.
	const renderer = win
		.locator(".incident-row")
		.filter({ hasText: "Renderer stopped" })
		.getByRole("button");
	await renderer.focus();
	for (const [event, run] of [
		["failed", "first"],
		["ready", "second"],
	]) {
		appendFileSync(
			join(folder, "core.log"),
			`${JSON.stringify({
				time: Date.now(),
				event,
				run,
				reason: "process",
				component: "core",
			})}\n`,
			{ mode: 0o600 },
		);
	}
	await expect(button("3 incidents")).toBeVisible();
	await expect(renderer).toBeFocused();
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].setSize(620, 490),
	);
	await button("3 incidents").focus();
	await win.keyboard.press("Shift+Tab");
	await expect(win.locator(".incidents section")).toHaveCount(0);
	await expect(button("Fill sidebar with Workspaces")).toBeFocused();
	await button("3 incidents").click();
	await button("Open folder").focus();
	await win.keyboard.press("Tab");
	await expect(win.locator(".incidents section")).toHaveCount(0);
	const db = new DatabaseSync(join(profile, "pages.sqlite"));
	db.exec("BEGIN IMMEDIATE");
	try {
		await button("Hide Nodes").click();
		await win.getByLabel("Node title").fill("new draft");
		await requestClose();
		await expect(win.locator("footer")).toContainText("Retry");
		assert.equal(rows().at(-1).event, "ready");
		await button("3 incidents").click();
		await expect(win.locator(".incidents section")).toBeInViewport({
			ratio: 1,
		});
		mkdirSync("artifacts", { recursive: true });
		const path = join(
			mkdtempSync(resolve("artifacts/incidents-")),
			"drawer.png",
		);
		console.log(path);
		await win.screenshot({ path });
		chmodSync(log, 0o400);
		await renderer.click();
		await expect(win.locator(".incidents")).toContainText(
			"Dismissal unconfirmed",
		);
		await expect(win.locator("footer")).toContainText("Retry");
	} finally {
		db.exec("ROLLBACK");
		db.close();
		chmodSync(log, 0o600);
	}
	await win.locator(".incident-warning button").click();
	await renderer.focus();
	await renderer.evaluate((el) => {
		el.click();
		el.click();
	});
	await expect(button("2 incidents")).toBeFocused();
	await expect(win.locator(".incidents [role=status]")).toHaveCount(0);
	assert.equal(rows().filter((r) => r.event === "ack").length, 1);
	await button("2 incidents").click();
	await win.locator("footer").getByRole("button", { name: "Retry" }).click();
	await expect(win.locator("footer output")).toHaveText("Saved");
	await end("close");
	assert.equal(rows().at(-1).event, "stop");
	assert.ok(!readFileSync(log, "utf8").includes(text));
	await launch();
	await win.getByRole("tab").first().click();
	await button("2 incidents").click();
	await expect(win.locator(".incident-row")).toHaveCount(2);
	await expect(win.locator(".incidents")).not.toContainText("Renderer stopped");
	await expect(win.getByLabel("Node title")).toHaveValue("new draft");
	await t.test(
		"reports a refused stop to the desktop outside its logs",
		async () => {
			writeFileSync(
				join(home, "notify-send"),
				'#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/notice"\n',
				{ mode: 0o700 },
			);
			chmodSync(log, 0o400);
			try {
				await end("close");
			} finally {
				chmodSync(log, 0o600);
			}
			assert.equal(rows().at(-1).event, "ready");
			const notice = join(home, "notice");
			await expect
				.poll(() => {
					try {
						return readFileSync(notice, "utf8");
					} catch {
						return "";
					}
				})
				.toBe("Rig\nCould not confirm the final desktop log entry.\n");
		},
	);
	await launch();
	await win.getByRole("tab").first().click();
	await expect(win.getByLabel("Node title")).toHaveValue("new draft");
	await button("3 incidents").click();
	await expect(win.locator(".incidents")).toContainText(
		"Previous run ended without confirmation",
	);
	await end("close");
	const busyAgain = new DatabaseSync(join(profile, "pages.sqlite"));
	busyAgain.exec("BEGIN EXCLUSIVE");
	try {
		await launch(false);
		await expect(win.locator("footer")).toContainText("open pages", {
			timeout: 8000,
		});
		await end("close");
		assert.deepEqual(
			rows()
				.slice(-2)
				.map((r) => [r.event, r.reason]),
			[
				["start", undefined],
				["failed", "startup"],
			],
		);
	} finally {
		busyAgain.exec("ROLLBACK");
		busyAgain.close();
	}
	await launch();
	await button("4 incidents").click();
	await expect(
		win.locator(".incident-row").filter({ hasText: "Startup failed" }),
	).toContainText("Recovered");
	await end("close");
});
