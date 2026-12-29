import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { _electron, expect } from "@playwright/test";

const [electron, main] = process.argv.slice(2);
process.chdir(process.env.HOME);
const note = "## Stage  \n東京 ✓";
for (const reopen of [false, true]) {
	const app = await _electron.launch({
		executablePath: electron,
		args: ["--ozone-platform=headless", "--disable-gpu", main],
		env: process.env,
		chromiumSandbox: true,
		timeout: 10000,
	});
	const child = app.process();
	try {
		// Trial mode skips user apps. Load the packaged host without starting it.
		await app.evaluate((_, entry) => {
			const load = process.getBuiltinModule("module").createRequire(entry);
			load("./apps/catalog.cjs");
			load("./apps/host.cjs");
			const root = process.getBuiltinModule("path").resolve(entry, "../..");
			if (!load.resolve("serve-static").startsWith(`${root}/node_modules/`))
				throw Error("Expected release-local app dependencies");
		}, main);
		const win = await app.firstWindow({ timeout: 6000 });
		win.setDefaultTimeout(5000);
		let crashed = false;
		win.on("crash", () => {
			crashed = true;
		});
		const title = win.getByRole("textbox", { name: "Node title" });
		const body = win.getByRole("textbox", { name: "Markdown" });
		await expect(
			win.getByRole("heading", { name: "No conversations yet", exact: true }),
		).toBeVisible();
		if (reopen) {
			await win
				.getByRole("tab", { name: "Preflight", selected: false, exact: true })
				.click();
		} else {
			await win.getByRole("button", { name: "New node" }).first().click();
			await title.fill("Preflight");
			await title.press("Enter");
			await expect(body).toBeFocused();
			await win.keyboard.insertText(note);
			await expect(win.getByRole("status")).toHaveText("Saved");
		}
		await expect(title).toHaveValue("Preflight");
		await expect
			.poll(() =>
				body.evaluate((el) =>
					Array.from(
						el.querySelectorAll(".cm-line"),
						(line) => line.textContent,
					).join("\n"),
				),
			)
			.toBe(note);
		const exited = once(child, "exit");
		await app.evaluate(({ BrowserWindow, ipcMain }, marker) => {
			ipcMain.once("drained", (_, ok) => {
				if (ok) process.getBuiltinModule("fs").writeFileSync(marker, "ok");
			});
			BrowserWindow.getAllWindows()[0].close();
		}, `${process.env.HOME}/closed-${reopen}`);
		assert.deepEqual(await exited, [0, null]);
		assert(!crashed && existsSync(`closed-${reopen}`));
	} finally {
		if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
	}
}
console.log("Preflight passed");
