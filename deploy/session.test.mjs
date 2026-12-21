import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { _electron, expect } from "@playwright/test";
import { exitFixture } from "../desktop/fixture-exit.mjs";

test("installed Rig keeps one Core across windows and recovers in the open journal", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-session-"));
	const bin = join(home, ".local/bin");
	const rig = join(bin, "Rig");
	const tree = join(home, ".local/opt/rig/releases/current");
	const profile = join(home, ".local/share/rig");
	const env = { HOME: home, PATH: "/usr/bin", TMPDIR: home };
	const args = ["--ozone-platform=headless", "--disable-gpu"];
	const core = join(tree, "target/debug/rig-core");
	const click = () => promisify(execFile)(rig, args, { env, timeout: 12000 });
	function owner() {
		const result = spawnSync(
			join(bin, "rig"),
			["core", "status", "--profile", profile],
			{ env, timeout: 6000 },
		);
		if (result.status === 1) return null;
		assert.equal(result.status, 0);
		return JSON.parse(result.stdout).pid;
	}
	async function stop() {
		const pid = owner();
		if (pid) {
			process.kill(pid, "SIGTERM");
			await expect.poll(() => existsSync(`/proc/${pid}`)).toBe(false);
		}
	}
	let app;
	async function launch(executablePath = rig) {
		app = await _electron.launch({
			executablePath,
			args,
			env,
			chromiumSandbox: true,
			timeout: 10000,
		});
		const win = await app.firstWindow({ timeout: 6000 });
		win.setDefaultTimeout(5000);
		return win;
	}
	async function close(code = 0) {
		const exit = once(app.process(), "exit", {
			signal: AbortSignal.timeout(8000),
		});
		await app.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows()[0].close(),
		);
		assert.deepEqual(await exit, [code, null]);
		app = undefined;
	}
	t.after(async () => {
		await exitFixture(app);
		if (existsSync(core)) await stop();
		rmSync(home, { recursive: true, force: true });
	});
	execFileSync("deploy/install.py", [], { env });
	for (const path of [
		"desktop",
		"target/desktop",
		"node_modules/electron/dist",
		"target/debug/rig",
		"target/debug/rig-core",
		"target/debug/rig-pages",
	]) {
		cpSync(path, join(tree, path), { recursive: true });
	}
	execFileSync(join(bin, "rig-deploy"), ["restore", "current"], { env });
	assert.equal(owner(), null);
	// Gate the real executable so the second click overlaps the first admission.
	renameSync(core, `${core}.real`);
	writeFileSync(
		core,
		`#!/bin/sh
echo started >> "$HOME/attempts"
while ! test -e "$HOME/release"; do sleep 0.02; done
exec "$0.real" "$@"
`,
		{ mode: 0o700 },
	);
	let win = await launch();
	await expect.poll(() => existsSync(join(home, "attempts"))).toBe(true);
	const second = click();
	writeFileSync(join(home, "release"), "");
	await second;
	const first = owner();
	assert.ok(first);
	assert.equal(readFileSync(join(home, "attempts"), "utf8"), "started\n");
	await win.getByRole("button", { name: "New page" }).first().click();
	await win.getByRole("textbox", { name: "Page title" }).fill("Session");
	await win.keyboard.press("Enter");
	await win.keyboard.insertText("First save");
	await expect(win.getByRole("status")).toHaveText("Saved");
	await close();
	assert.equal(owner(), first);
	const db = new DatabaseSync(join(profile, "pages.sqlite"), { timeout: 1000 });
	t.after(() => db.close());
	db.prepare(
		"INSERT INTO conversations(rig,page,cwd,account,root,session,provider) VALUES(?,1,'nodes/1','Local',?,?,'codex')",
	).run(crypto.randomUUID(), join(home, ".codex"), crypto.randomUUID());
	win = await launch();
	const body = () => win.getByRole("textbox", { name: "Markdown" });
	await expect(body()).toHaveText("First save");
	await win.locator(".session-open").click();
	await win.getByRole("button", { name: "Journal", exact: true }).click();
	const status = win.locator(".journal-auto");
	await expect(status).toContainText("Core online");
	assert.equal(owner(), first);
	assert.equal(readFileSync(join(home, "attempts"), "utf8"), "started\n");
	await stop();
	await expect(status).toContainText("Core unavailable");
	writeFileSync(core, "#!/bin/sh\nexit 3\n");
	await assert.rejects(click(), {
		code: 1,
		stderr: /Core startup unconfirmed/,
	});
	assert.equal(owner(), null);
	await expect(status).toContainText("Core unavailable");
	await win.getByRole("button", { name: "Close conversation" }).click();
	await body().click();
	await win.keyboard.press("Control+End");
	await win.keyboard.insertText(" and recovery");
	await expect(win.getByRole("status")).toHaveText("Saved");
	await win.locator(".session-open").click();
	await win.getByRole("button", { name: "Journal", exact: true }).click();
	await expect(status).toContainText("Core unavailable");
	renameSync(`${core}.real`, core);
	await click();
	const replacement = owner();
	assert.ok(replacement && replacement !== first);
	await expect(status).toContainText("Core online");
	await expect(status.getByRole("button", { name: "Enable…" })).toBeEnabled();
	mkdirSync("artifacts", { recursive: true });
	const artifacts = mkdtempSync(resolve("artifacts/installed-"));
	console.log(artifacts);
	await win.screenshot({ path: join(artifacts, "online.png") });
	await win.getByRole("button", { name: "Close conversation" }).click();
	db.exec(
		"CREATE TRIGGER fail BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT,'blocked'); END",
	);
	const title = win.getByRole("textbox", { name: "Page title" });
	await title.fill("Held draft");
	await expect(win.getByRole("button", { name: "Retry" })).toBeVisible();
	await stop();
	await click();
	const resumed = owner();
	assert.ok(resumed && resumed !== replacement);
	await expect(title).toHaveValue("Held draft");
	db.exec("DROP TRIGGER fail");
	await win.getByRole("button", { name: "Retry" }).click();
	await expect(win.getByRole("status")).toHaveText("Saved");
	await close();
	assert.equal(owner(), resumed);
	await stop();
	// Failed cold admission must not prevent a save or report success on close.
	renameSync(core, `${core}.real`);
	writeFileSync(core, '#!/bin/sh\ntouch "$HOME/failed"\nexit 3\n', {
		mode: 0o700,
	});
	win = await launch();
	await expect.poll(() => existsSync(join(home, "failed"))).toBe(true);
	assert.equal(owner(), null);
	await expect(win.getByRole("textbox", { name: "Page title" })).toHaveValue(
		"Held draft",
	);
	await win.getByRole("textbox", { name: "Page title" }).fill("Saved offline");
	await expect(win.getByRole("status")).toHaveText("Saved");
	await close(1);
	renameSync(`${core}.real`, core);
	// Force a normal close before the launcher's first successful probe.
	const delayed = join(home, "Rig");
	writeFileSync(
		delayed,
		`#!/usr/bin/python3 -I
import os, runpy, time
main = runpy.run_path(os.environ["HOME"] + "/.local/bin/Rig")["main"]
g = main.__globals__
ready = g["ready"]
def after_close(profile, tree, pid, exited, deadline):
    while not exited() and time.monotonic() < deadline:
        time.sleep(0.02)
    ready(profile, tree, pid, exited, deadline)
g["ready"] = after_close
main()
`,
		{ mode: 0o700 },
	);
	win = await launch(delayed);
	await expect(body()).toHaveText("First save and recovery");
	await close();
	const early = owner();
	assert.ok(early);
	win = await launch();
	await expect(body()).toHaveText("First save and recovery");
	assert.equal(owner(), early);
	await close();
	assert.equal(owner(), early);
	await stop();
	// First launch in a new session with a saved profile.
	win = await launch();
	await expect(body()).toHaveText("First save and recovery");
	await expect(win.getByRole("textbox", { name: "Page title" })).toHaveValue(
		"Saved offline",
	);
	await expect.poll(owner).toBeGreaterThan(0);
	await close();
});
