// Companion to tray.py. Hold a real unsaved revision across menu activation.
import assert from "node:assert/strict";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect } from "@playwright/test";
import { exitFixture } from "../../desktop/fixture-exit.mjs";

const profile = process.env.RIG_PROFILE_DIR;
assert.equal(profile, join(process.env.HOME, "profile"));
const db = new DatabaseSync(join(profile, "pages.sqlite"));
let app;
async function launch() {
	app = await _electron.launch({
		executablePath: resolve("node_modules/electron/dist/electron"),
		args: ["--ozone-platform=headless", "--disable-gpu", process.argv[2]],
		env: process.env,
		chromiumSandbox: true,
		timeout: 10000,
	});
	const win = await app.firstWindow({ timeout: 5000 });
	win.setDefaultTimeout(5000);
	return win;
}
async function close() {
	const exited = once(app.process(), "exit", {
		signal: AbortSignal.timeout(6000),
	});
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].close(),
	);
	assert.deepEqual(await exited, [0, null]);
	app = undefined;
}
async function checkpoint(name) {
	console.log(name);
	process.stdin.resume();
	await once(process.stdin, "data", { signal: AbortSignal.timeout(12000) });
	process.stdin.pause();
}
async function drain(win) {
	const title = win.getByRole("textbox", { name: "Page title" });
	await expect(title).toBeEditable();
	await checkpoint("ready");
	await title.fill("During drain");
	await expect(win.getByRole("status")).toHaveText("Saved");
	await close();
	const reopened = await launch();
	const current = reopened.getByRole("textbox", { name: "Page title" });
	await expect(current).toHaveValue("During drain");
	if (process.argv[3] === "open") {
		await checkpoint("offline");
	} else {
		// Keep periodic reads from occupying the bridge ahead of this save.
		const pid = await app.evaluate(({ ipcMain }) => {
			ipcMain.removeHandler("summaries");
			ipcMain.handle("summaries", () => undefined);
			return process.pid;
		});
		db.exec(`CREATE TABLE updates(title);
			CREATE TRIGGER saved AFTER UPDATE OF title ON pages
			BEGIN INSERT INTO updates VALUES(new.title); END`);
		await checkpoint(String(pid));
		await current.fill("Queued");
		await expect(reopened.getByRole("status")).toHaveText("Saved");
		await close();
		await expect(
			(await launch()).getByRole("textbox", { name: "Page title" }),
		).toHaveValue("Queued");
		assert.deepEqual(
			db
				.prepare("SELECT title FROM updates")
				.all()
				.map((row) => row.title),
			["Queued"],
		);
	}
	await close();
}
async function draft(win) {
	const body = win.getByRole("textbox", { name: "Markdown" });
	await expect(win.getByRole("textbox", { name: "Page title" })).toBeEditable();
	await body.focus();
	db.exec("BEGIN IMMEDIATE");
	try {
		await win.keyboard.insertText("Pending");
		await expect(win.getByRole("alert")).toContainText("save");
		await checkpoint("draft");
		await expect(body).toHaveText("Pending");
		await expect(win.getByRole("alert")).toContainText("save");
		assert.equal(
			db.prepare("SELECT body FROM pages ORDER BY id DESC LIMIT 1").get().body,
			"",
		);
	} finally {
		db.exec("ROLLBACK");
	}
	await win.getByRole("button", { name: "Retry" }).click();
	await expect(win.getByRole("status")).toHaveText("Saved");
	await body.press("Control+End");
	await win.keyboard.insertText(" and continued");
	await close();
	await expect(
		(await launch()).getByRole("textbox", { name: "Markdown" }),
	).toHaveText("Pending and continued");
	await close();
}
try {
	const win = await launch();
	const rows = win.locator("button.page");
	await expect(
		win.getByRole("button", { name: "New page" }).first(),
	).toBeEnabled();
	const initial = db
		.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL")
		.get().n;
	await win.getByRole("button", { name: "New page" }).first().click();
	await expect(rows).toHaveCount(initial + 1);
	if (process.argv[3] === "draft") await draft(win);
	else await drain(win);
} finally {
	db.close();
	await exitFixture(app);
}
