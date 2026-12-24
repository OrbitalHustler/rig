import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect } from "@playwright/test";
import { serve } from "../../desktop/fixture-core.mjs";
import { exitFixture } from "../../desktop/fixture-exit.mjs";

const [home, thread] = process.argv.slice(2);
assert.ok(home.startsWith("/tmp/rig-talk-") && realpathSync(home) === home);
const profile = join(home, "profile");
const env = { HOME: home, PATH: process.env.PATH, RIG_PROFILE_DIR: profile };
await serve(profile, env).stop();
const db = new DatabaseSync(join(profile, "pages.sqlite"));
db.prepare(
	"INSERT INTO conversations(rig,cwd,account,root,session,provider) VALUES(?,?,'',?,?,'codex')",
).run(crypto.randomUUID(), join(home, "work"), join(home, "codex"), thread);
db.exec(
	"INSERT INTO codex_imports SELECT rig FROM conversations;INSERT INTO conversation_names SELECT rig,'Station survey' FROM conversations",
);
db.close();
const core = serve(profile, env, false);
let app;
try {
	app = await _electron.launch({
		executablePath: resolve("node_modules/electron/dist/electron"),
		args: ["--ozone-platform=headless", "--disable-gpu", "desktop/main.cjs"],
		env,
	});
	const win = await app.firstWindow();
	win.setDefaultTimeout(5000);
	await win.getByRole("button", { name: "All conversations" }).click();
	const open = win.locator(".session-open").first();
	await expect(open).toBeVisible();
	const times = [];
	for (let i = 0; i < 11; i++) {
		const time = await open.evaluate(async (button) => {
			const start = performance.now();
			button.click();
			const log = () => document.querySelector(".read-log");
			while (!log()?.textContent.includes("500 stations checked")) {
				if (performance.now() - start > 5000)
					throw Error(
						document.querySelector(".chat")?.textContent.slice(0, 260),
					);
				await new Promise(requestAnimationFrame);
			}
			await new Promise(requestAnimationFrame);
			return performance.now() - start;
		});
		await expect(
			win.getByText("500 stations checked", { exact: true }),
		).toBeInViewport();
		if (i) times.push(time);
		if (i < 10)
			await win.getByRole("button", { name: "Close conversation" }).click();
	}
	times.sort((a, b) => a - b);
	console.log(
		"2000 turns with 500 commands, warm milliseconds",
		times,
		"median",
		(times[4] + times[5]) / 2,
		"p95",
		times[9],
	);
	await expect(win.locator(".work-toggle").last()).toContainText(
		"500 commands",
	);
	await win.locator(".work-toggle").last().click();
	await win.locator(".work-label").filter({ hasText: "499" }).last().click();
	await expect(win.locator(".read-work pre")).toContainText("station 499");
	assert.ok(times[9] < 200);
} finally {
	await exitFixture(app);
	await core.stop();
}
