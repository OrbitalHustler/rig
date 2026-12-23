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
	const manager = join(home, "manager");
	mkdirSync(manager);
	for (const name of ["systemctl", "systemd-run"])
		cpSync("deploy/fixture-manager.py", join(manager, name));
	const env = {
		HOME: home,
		PATH: `${manager}:/usr/bin`,
		TMPDIR: home,
		DBUS_SYSTEM_BUS_ADDRESS: "unix:path=/nonexistent",
	};
	const args = ["--ozone-platform=headless", "--disable-gpu"];
	const core = join(tree, "target/debug/rig-core");
	const click = () =>
		promisify(execFile)(rig, args, {
			env: { ...env, XDG_ACTIVATION_TOKEN: "fixture-token" },
			timeout: 12000,
		});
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
			await expect
				.poll(() => existsSync(join(home, "service.json")))
				.toBe(false);
		}
	}
	let app;
	async function launch() {
		app = await _electron.launch({
			executablePath: join(tree, "node_modules/electron/dist/electron"),
			args: [...args, join(tree, "desktop/main.cjs")],
			env,
			chromiumSandbox: true,
			timeout: 10000,
		});
		const win = await app.firstWindow({ timeout: 6000 });
		win.setDefaultTimeout(5000);
		return win;
	}
	async function close() {
		const exit = once(app.process(), "exit", {
			signal: AbortSignal.timeout(8000),
		});
		await app.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows()[0].close(),
		);
		assert.deepEqual(await exit, [0, null]);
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
	const launcher = join(tree, "launcher");
	cpSync("deploy/rig-deploy", launcher);
	// Only the expensive build and display differ from an installed switch.
	const nextTree = join(tree, "../next");
	cpSync(tree, nextTree, { recursive: true });
	const install = (rollback = false) =>
		promisify(execFile)(
			"/usr/bin/python3",
			[
				"-I",
				"-c",
				`import runpy, sys
g = runpy.run_path(sys.argv[1])["deploy"].__globals__
g["stage"] = lambda: "next"
g["deploy"](sys.argv[2:])`,
				join(bin, "rig-deploy"),
				...(rollback ? ["rollback"] : []),
			],
			{ env, timeout: 30000 },
		);
	for (const script of [join(bin, "rig-deploy"), launcher]) {
		writeFileSync(
			script,
			readFileSync(script, "utf8").replace(
				"tree / MAIN, *args",
				'tree / MAIN, "--ozone-platform=headless", "--disable-gpu", *args',
			),
		);
	}
	// Exercise the production bridge identity and drain checks on the assembled release.
	execFileSync(
		"/usr/bin/python3",
		[
			"-I",
			"-c",
			`import runpy, sys
from pathlib import Path
preflight = runpy.run_path(sys.argv[1])["preflight"]
preflight(Path.cwd(), Path(sys.argv[2]))`,
			launcher,
			tree,
		],
		{ env, timeout: 130000 },
	);
	execFileSync(join(bin, "rig-deploy"), ["restore", "current"], { env });
	assert.equal(owner(), null);
	// Gate the real executable so the second click overlaps the first admission.
	function gateService(script) {
		renameSync(core, `${core}.real`);
		writeFileSync(
			core,
			`#!/bin/sh
if [ "$1" != serve ]; then exec "$0.real" "$@"; fi
${script}
`,
			{ mode: 0o700 },
		);
	}
	gateService(`echo $$ > "$HOME/candidate"
while ! test -e "$HOME/release"; do sleep 0.02; done
exec "$0" "$@"`);
	let win = await launch();
	await app.evaluate(({ app }) => {
		globalThis.reopens = [];
		app.on("second-instance", (_event, _argv, _cwd, data) =>
			globalThis.reopens.push(data?.activationToken),
		);
	});
	const firstOpen = click();
	secondDone = Promise.allSettled([firstOpen]);
	await expect.poll(() => existsSync(join(home, "candidate"))).toBe(true);
	const second = click();
	// Observe rejection immediately, but require success below on the normal path.
	secondDone = Promise.allSettled([firstOpen, second]);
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
					`${core}.real\0bridge\0${join(profile, "pages.sqlite")}\0--subscribe\0`,
			),
	);
	assert.ok(bridge);
	await win.getByRole("button", { name: "New page" }).first().click();
	const initialTitle = win.getByRole("textbox", { name: "Page title" });
	// Creation needs the same writer we are about to hold for autosave.
	await expect(initialTitle).toBeEditable();
	const db = new DatabaseSync(join(profile, "pages.sqlite"), { timeout: 1000 });
	t.after(() => db.close());
	// Hold a real offline autosave across the managed child's lock attempt.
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
			.toBe(`${core}\0serve\0--profile\0${profile}\0--session\0\0`);
		await expect.poll(() => waiting(candidate), fast).toContain("nanosleep");
	} finally {
		db.exec("ROLLBACK");
	}
	await Promise.all([firstOpen, second]);
	assert.deepEqual(await app.evaluate(() => globalThis.reopens), [
		"fixture-token",
		"fixture-token",
	]);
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
	assert.deepEqual(cli("--sidebar"), { rows: [] });
	assert.equal(owner(), first);
	assert.equal(readFileSync(join(home, "attempts"), "utf8"), "started\n");

	await win.keyboard.press("Enter");
	const page = (args, input = "") =>
		JSON.parse(
			execFileSync(
				join(bin, "rig"),
				["page", ...args.map(String), "--profile", profile],
				{ env, input, timeout: 6000 },
			),
		);
	const edit = win.getByRole("textbox", { name: "Markdown" });
	const row = (id) => win.locator(`#page-${id}`);
	const version = (tree) => ["--tree-version", tree.treeVersion];
	await win.keyboard.insertText("First");
	const other = page(["create", "--title", "Worker"], "start\n");
	await expect(row(other.id)).toHaveText("Worker");
	await expect(edit).toBeFocused();
	await win.keyboard.insertText(" save");
	await expect(win.getByRole("status")).toHaveText("Saved");
	assert.equal(page(["read", 1]).body, "First save");
	const more = page(["append", other.id], "done\n");
	assert.equal(more.body, "start\ndone\n");
	page(
		["write", other.id, "--title", "Complete", "--revision", more.revision],
		more.body,
	);
	await expect(row(other.id)).toHaveText("Complete");
	const moved = page([
		"move",
		other.id,
		"--parent",
		1,
		...version(page(["tree"])),
	]);
	await expect(row(other.id).locator("xpath=ancestor::li")).toHaveCount(2);
	const deleted = page(["delete", other.id, ...version(moved)]);
	await expect(row(other.id)).toHaveCount(0);
	page(["restore", deleted.undo, ...version(deleted)]);
	await expect(row(other.id)).toHaveText("Complete");
	await expect(edit).toBeFocused();
	// Expire a real incumbent probe, then let its read complete. The
	// launcher must obtain a fresh healthy response before starting Core.
	await stop();
	const offline = page(["append", 1], " offline");
	await expect(edit).toHaveText(offline.body);
	const original = readFileSync(launcher, "utf8");
	writeFileSync(
		launcher,
		original +
			`
original = exchange
def observe(*args):
    global exchange
    os.kill(${bridge}, signal.SIGSTOP)
    try:
        reply = original(*args)
    finally:
        os.kill(${bridge}, signal.SIGCONT)
    if reply and "status" not in reply:
        print("expired", flush=True)
        exchange = original
    return reply
exchange = observe
`,
	);
	try {
		const result = await click();
		assert.equal(result.stdout.trim(), "expired");
	} finally {
		writeFileSync(launcher, original);
		process.kill(bridge, "SIGCONT");
	}
	const recovered = owner();
	assert.ok(recovered && recovered !== first);
	// Explicit activation must surface a live window even if its storage
	// bridge has just exited. Passive probes must never activate it.
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].hide(),
	);
	process.kill(bridge, "SIGKILL");
	await expect.poll(() => existsSync(`/proc/${bridge}`)).toBe(false);
	await click();
	await expect
		.poll(() =>
			app.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows()[0].isVisible(),
			),
		)
		.toBe(true);
	await expect(initialTitle).toHaveValue("Session");
	page(["write", 1, "--revision", offline.revision], "First save");
	await expect(edit).toHaveText("First save");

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
	gateService("exit 3");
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
	await expect.poll(owner, { timeout: 8000 }).toBeGreaterThan(0);
	await Promise.all([click(), click()]);
	const resumed = owner();
	assert.ok(resumed && resumed !== replacement);
	await assert.rejects(install(), { code: 1, stderr: /veto/ });
	assert.equal(owner(), resumed);
	await expect(title).toHaveValue("Held draft");
	db.exec("DROP TRIGGER fail");
	await win.getByRole("button", { name: "Retry" }).click();
	await expect(win.getByRole("status")).toHaveText("Saved");
	// Keep an ordinary close in flight until the editor sees the later open.
	for (const veto of [true, false]) {
		await app.evaluate(({ BrowserWindow }) => {
			const contents = BrowserWindow.getAllWindows()[0].webContents;
			const send = contents.send.bind(contents);
			contents.send = (channel, ...args) => {
				if (channel !== "close") return send(channel, ...args);
				contents.send = send;
				globalThis.releaseClose = () => send("close");
			};
			BrowserWindow.getAllWindows()[0].close();
		});
		const next = click();
		secondDone = Promise.allSettled([next]);
		await new Promise((r) => setTimeout(r, 650));
		assert.equal(next.child.exitCode, null, "reopen confirmed during close");
		if (veto)
			db.exec(
				"CREATE TRIGGER hold BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT,'hold'); END",
			);
		if (veto) await title.fill("Save veto");
		const gone = veto
			? null
			: once(app.process(), "exit", { signal: AbortSignal.timeout(8000) });
		await app.evaluate(() => globalThis.releaseClose());
		await next;
		if (veto) {
			await expect(win.getByRole("button", { name: "Retry" })).toBeVisible();
			db.exec("DROP TRIGGER hold");
			await win.getByRole("button", { name: "Retry" }).click();
			await expect(win.getByRole("status")).toHaveText("Saved");
			await title.fill("Held draft");
			await expect(win.getByRole("status")).toHaveText("Saved");
		} else {
			assert.deepEqual(await gone, [0, null]);
			app = undefined;
			execFileSync(launcher, ["close", profile, String(resumed)], {
				env,
				timeout: 10000,
			});
		}
	}
	assert.equal(owner(), resumed);
	await stop();
	// A short-lived cold launcher leaves a usable editor and service.
	await click();
	const early = owner();
	assert.ok(early);
	execFileSync(launcher, ["close", profile, String(early)], {
		env,
		timeout: 10000,
	});
	assert.equal(owner(), early);
	win = await launch();
	await expect(body()).toHaveText("First save and recovery");
	await expect(win.getByRole("textbox", { name: "Page title" })).toHaveValue(
		"Held draft",
	);
	// Delay the 300ms debounce. Only a successful close flush can put the
	// visible text in both the final backup and the next release.
	await win.evaluate(() => {
		const schedule = window.setTimeout;
		window.setTimeout = (fn, ms, ...args) =>
			schedule(fn, ms === 300 ? 60000 : ms, ...args);
	});
	const draft = "Install Δ";
	await win.getByRole("textbox", { name: "Page title" }).fill(draft);
	assert.equal(page(["read", 1]).title, "Held draft");
	const exited = once(app.process(), "exit", {
		signal: AbortSignal.timeout(30000),
	});
	const { stdout } = await install();
	assert.deepEqual(await exited, [0, null]);
	app = undefined;
	assert.match(stdout, /Confirmed: next/);
	const backup = new DatabaseSync(stdout.match(/^Backup: (.+)$/m)[1], {
		readOnly: true,
	});
	try {
		assert.equal(
			backup.prepare("SELECT title FROM pages WHERE id = 1").get().title,
			draft,
		);
	} finally {
		backup.close();
	}
	assert.equal(page(["read", 1]).title, draft);
	const committed = page(["append", 1], " after switch");
	assert.match((await install(true)).stdout, /Confirmed: current/);
	assert.equal(page(["read", 1]).body, committed.body);
	execFileSync(launcher, ["close", profile, String(owner())], {
		env,
		timeout: 10000,
	});
	// A failed primary is different from an intentional early close and from
	// an incoming activation passed to an existing editor.
	const main = join(tree, "desktop/main.cjs");
	const originalMain = readFileSync(main, "utf8");
	await stop();
	try {
		// The original primary owns the singleton before its socket exists.
		writeFileSync(
			main,
			originalMain.replace(
				"function listen(dispatch) {",
				`function listen(dispatch) {
			fs.writeFileSync(process.env.HOME+"/binding","1");
			if(!fs.existsSync(process.env.HOME+"/bind-now")){
				const wait=setInterval(()=>{
					if(!fs.existsSync(process.env.HOME+"/bind-now"))return;
					clearInterval(wait);
					listen(dispatch);
				},10);return;
			}`,
			),
		);
		const first = click();
		const killed = Promise.allSettled([first]);
		await expect.poll(() => existsSync(join(home, "binding"))).toBe(true);
		first.child.kill("SIGKILL");
		await killed;
		const fresh = click();
		secondDone = Promise.allSettled([fresh]);
		await new Promise((r) => setTimeout(r, 450));
		writeFileSync(join(home, "bind-now"), "");
		await fresh;
		const admitted = owner();
		assert.ok(admitted);
		execFileSync(launcher, ["close", profile, String(admitted)], {
			env,
			timeout: 10000,
		});
		await stop();
		for (const fault of [
			"app.requestSingleInstanceLock = () => false;",
			'app.on("browser-window-created",(_,win)=>win.webContents.once("dom-ready",()=>process.kill(win.webContents.getOSProcessId(),"SIGKILL")));',
		]) {
			writeFileSync(
				main,
				originalMain.replace(
					'app.setName("Rig");',
					`${fault}\napp.setName("Rig");`,
				),
			);
			await assert.rejects(click(), { code: 1 });
			assert.equal(owner(), null);
		}
		writeFileSync(
			main,
			originalMain.replace(
				'app.setName("Rig");',
				'app.on("browser-window-created",(_,win)=>win.once("ready-to-show",()=>win.close()));\napp.setName("Rig");',
			),
		);
		await click();
		assert.ok(owner());
	} finally {
		writeFileSync(main, originalMain);
	}
});
