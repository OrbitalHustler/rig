import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { _electron } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import { exitFixture } from "./fixture-exit.mjs";

export function fixture(t) {
	const home = mkdtempSync(join(tmpdir(), "rig-control-"));
	const profile = join(home, "profile");
	mkdirSync(profile);
	// The window can still be saving its layout when the fixture installs its trigger.
	const db = new DatabaseSync(join(profile, "pages.sqlite"), { timeout: 1000 });
	let app, storage;
	async function restart() {
		await storage?.stop();
		storage = serve(profile, { HOME: home });
		return storage;
	}
	t.after(async () => {
		await Promise.all([exitFixture(app), storage?.stop()]);
		db.close();
		rmSync(home, { recursive: true, force: true });
	});
	async function launch(start = true) {
		if (start && !storage) await restart();
		app = await _electron.launch({
			executablePath: resolve("node_modules/electron/dist/electron"),
			args: ["--ozone-platform=headless", "--disable-gpu", "desktop/main.cjs"],
			env: { HOME: home, PATH: process.env.PATH, RIG_PROFILE_DIR: profile },
			chromiumSandbox: true,
			timeout: 10000,
		});
		const child = app.process();
		// Playwright can discard the process handle before the after hook runs.
		child.once("exit", () => {
			app = undefined;
		});
		const win = await app.firstWindow({ timeout: 5000 });
		win.setDefaultTimeout(5000);
		async function send(fields = {}) {
			const request = {
				op: "probe",
				profile,
				release: process.cwd(),
				...fields,
			};
			const { stdout } = await promisify(execFile)(
				"/usr/bin/python3",
				[
					"-I",
					"desktop/control.py",
					profile,
					String(child.pid),
					JSON.stringify(request),
				],
				{ timeout: 7000 },
			);
			return JSON.parse(stdout);
		}
		const exit = () =>
			once(child, "exit", { signal: AbortSignal.timeout(8000) });
		async function manual() {
			const exited = exit();
			await app.evaluate(({ BrowserWindow }) => {
				BrowserWindow.getAllWindows()[0].close();
			});
			assert.deepEqual(await exited, [0, null]);
		}
		return { win, send, manual, exit, pid: child.pid };
	}
	return { profile, db, launch, restart };
}
