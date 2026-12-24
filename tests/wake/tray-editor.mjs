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
		executablePath: resolve(
			process.argv[2],
			"../../node_modules/electron/dist/electron",
		),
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
	const title = win.getByRole("textbox", { name: "Node title" });
	await title.fill("Before Quit");
	const exited = once(app.process(), "exit", {
		signal: AbortSignal.timeout(12000),
	});
	console.log("ready");
	assert.deepEqual(await exited, [0, null]);
	assert.equal(
		db.prepare("SELECT title FROM pages").get().title,
		"Before Quit",
	);
	app = undefined;
}
async function draft(win) {
	const body = win.getByRole("textbox", { name: "Markdown" });
	await expect(win.getByRole("textbox", { name: "Node title" })).toBeEditable();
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
	const reopened = await launch();
	await reopened.locator("button.page").filter({ hasText: "Untitled" }).click();
	await expect(reopened.getByRole("textbox", { name: "Markdown" })).toHaveText(
		"Pending and continued",
	);
	await close();
}
try {
	const win = await launch();
	const rows = win.locator("button.page");
	await expect(
		win.getByRole("button", { name: "New node" }).first(),
	).toBeEnabled();
	const initial = db
		.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL")
		.get().n;
	await win.getByRole("button", { name: "New node" }).first().click();
	await expect(rows).toHaveCount(initial + 1);
	if (process.argv[3] === "draft") await draft(win);
	else await drain(win);
} finally {
	db.close();
	await exitFixture(app);
}
