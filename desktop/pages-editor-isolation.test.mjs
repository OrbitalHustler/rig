import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { sharedEditor } from "./fixture-pages.mjs";

test("a reused Electron host gives each editor clean storage and a new Core", async (t) => {
	let previous;
	for (const label of ["first", "second"])
		await t.test(label, async (t) => {
			const d = sharedEditor(t);
			const w = await d.launch();
			await expect(w.locator("[data-pages-loaded=true]")).toBeVisible();
			await expect(d.rows()).toHaveCount(0);
			const state = await d.evaluateHandle(({ app, ipcMain }) => [
				app.hasSingleInstanceLock(),
				ipcMain.listenerCount("frame"),
				app.listenerCount("second-instance"),
			]);
			assert.deepEqual(await state.jsonValue(), [true, 1, 1]);
			await state.dispose();
			if (previous) {
				assert.equal(d.electronPid(), previous.host);
				assert.notEqual(d.pid(), previous.core);
			}
			previous = { host: d.electronPid(), core: d.pid() };
			assert.equal(
				await w.evaluate(() => localStorage.getItem("previous")),
				null,
			);
			await w.evaluate(
				(value) => localStorage.setItem("previous", value),
				label,
			);
			await d.create();
			await d.title().fill(label);
			await d.close();
		});
});
