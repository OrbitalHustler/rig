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
	const release = join(home, "release");
	function releaseCandidate() {
		if (existsSync(`${core}.real`)) renameSync(`${core}.real`, core);
		writeFileSync(release, "");
	}
	let secondDone;
	t.after(async () => {
		if (!existsSync(release)) releaseCandidate();
		await secondDone;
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
	]) {
		cpSync(path, join(tree, path), { recursive: true });
	}
	execFileSync(join(bin, "rig-deploy"), ["restore", "current"], { env });
	assert.equal(owner(), null);
	// Count every supervisor attempt in the disposable dispatcher, including
	// launches after the executable gate has been removed.
	const dispatcher = join(bin, "rig-deploy");
	writeFileSync(
		dispatcher,
		readFileSync(dispatcher, "utf8").replace(
			"def deploy(args):",
			`def deploy(args):
    if args[:1] == ["_session"]:
        with (Path.home() / "attempts").open("a") as log:
            print("started", file=log)`,
		),
	);
	// Gate the real executable so the second click overlaps the first admission.
	function gateSupervisor(script) {
		renameSync(core, `${core}.real`);
		writeFileSync(
			core,
			`#!/bin/sh
if [ "$1" != supervised ]; then exec "$0.real" "$@"; fi
${script}
`,
			{ mode: 0o700 },
		);
	}
	gateSupervisor(`echo $$ > "$HOME/candidate"
while ! test -e "$HOME/release"; do sleep 0.02; done
exec "$0" "$@"`);
	let win = await launch();
	await expect.poll(() => existsSync(join(home, "candidate"))).toBe(true);
	const second = click();
	// Observe rejection immediately, but require success below on the normal path.
	secondDone = Promise.allSettled([second]);
	const waiting = (pid) => readFileSync(`/proc/${pid}/wchan`, "utf8");
	await expect.poll(() => waiting(second.child.pid)).toMatch(/lock/);
	const electron = await app.evaluate(() => process.pid);
	const bridge = Number(
		readFileSync(`/proc/${electron}/task/${electron}/children`, "utf8")
			.trim()
			.split(" ")
			.find(
				(pid) =>
					readFileSync(`/proc/${pid}/cmdline`, "utf8") ===
					`${core}.real\0bridge\0${join(profile, "pages.sqlite")}\0`,
			),
	);
	assert.ok(bridge);
	await win.getByRole("button", { name: "New page" }).first().click();
	const initialTitle = win.getByRole("textbox", { name: "Page title" });
	// Creation needs the same writer we are about to hold for autosave.
	await expect(initialTitle).toBeEditable();
	const db = new DatabaseSync(join(profile, "pages.sqlite"), { timeout: 1000 });
	t.after(() => db.close());
	// Hold a real offline autosave across the supervised child's lock attempt.
	const candidate = Number(readFileSync(join(home, "candidate"), "utf8"));
	const fast = { intervals: [10, 20, 30], timeout: 1500 };
	db.exec("BEGIN IMMEDIATE");
	try {
		await initialTitle.fill("Session");
		await expect.poll(() => waiting(bridge), fast).toContain("nanosleep");
		// The bridge checks the release executable before dispatching edits.
		releaseCandidate();
		await expect
			.poll(() => readFileSync(`/proc/${candidate}/cmdline`, "utf8"), fast)
			.toBe(`${core}\0supervised\0--profile\0${profile}\0`);
		await expect.poll(() => waiting(candidate), fast).toContain("nanosleep");
	} finally {
		db.exec("ROLLBACK");
	}
	await second;
	await expect(win.getByRole("status")).toHaveText("Saved");
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Session");
	const first = owner();
	assert.equal(first, candidate);
	assert.notEqual(first, bridge);
	const cli = (...args) =>
		JSON.parse(execFileSync(join(bin, "rig"), args, { env, timeout: 6000 }));
	assert.deepEqual(cli("conversation", "list", "--profile", profile), {
		conversations: [],
	});
	assert.deepEqual(cli("--sidebar"), []);
	assert.equal(owner(), first);
	assert.equal(readFileSync(join(home, "attempts"), "utf8"), "started\n");

	await win.keyboard.press("Enter");
	await win.keyboard.insertText("First save");
	await expect(win.getByRole("status")).toHaveText("Saved");
	// Expire a real incumbent probe, then let its read complete. The
	// launcher must obtain a fresh healthy response before starting Core.
	await stop();
	const probe = join(home, "Rig");
	writeFileSync(
		probe,
		`#!/usr/bin/python3 -I
import os, runpy, signal
main = runpy.run_path(os.environ["HOME"] + "/.local/bin/Rig")["main"]
g = main.__globals__
exchange = g["exchange"]
def observe(*args):
    os.kill(${bridge}, signal.SIGSTOP)
    try:
        reply = exchange(*args)
    finally:
        os.kill(${bridge}, signal.SIGCONT)
    if reply and "status" not in reply:
        print("expired", flush=True)
        g["exchange"] = exchange
    return reply
g["exchange"] = observe
main()
`,
		{ mode: 0o700 },
	);
	try {
		const result = await promisify(execFile)(probe, args, {
			env,
			timeout: 10000,
		});
		assert.equal(result.stdout.trim(), "expired");
	} finally {
		process.kill(bridge, "SIGCONT");
	}
	const recovered = owner();
	assert.ok(recovered && recovered !== first);
	await close();
	assert.equal(owner(), recovered);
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
	assert.equal(owner(), recovered);
	assert.equal(
		readFileSync(join(home, "attempts"), "utf8"),
		"started\nstarted\n",
	);
	await stop();
	await expect(status).toContainText("Core unavailable");
	gateSupervisor("exit 3");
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
	assert.ok(replacement && replacement !== recovered);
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
	process.kill(replacement, "SIGKILL");
	await expect.poll(() => existsSync(`/proc/${replacement}`)).toBe(false);
	await Promise.all([click(), click()]);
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
	gateSupervisor('touch "$HOME/failed"\nexit 3');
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
