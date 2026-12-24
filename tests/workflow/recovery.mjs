// Only called inside run.py's disposable PID, home and network namespaces.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readlinkSync, symlinkSync } from "node:fs";
import { expect } from "@playwright/test";

export async function recovery({ win, root, daemon, cli, button, setModel }) {
	const socket = `${root}/app-server-control/app-server-control.sock`;
	const target = readlinkSync(socket);
	const managed = daemon("stop");
	assert.equal(managed.status, "stopped");
	assert.equal(existsSync(target), false);
	symlinkSync(target, socket);

	// Keep the real standalone owner open throughout discovery and import.
	let id;
	let replies = 0;
	setModel((thread) => {
		id ??= thread;
		assert.equal(thread, id);
		return ++replies === 1 ? "STANDALONE_READY" : "STANDALONE_STILL_HERE";
	});
	let screen = "";
	async function standalone(args) {
		screen = "";
		const tui = spawn(
			"script",
			[
				"-qec",
				`stty rows 40 cols 140; exec codex --no-daemon --no-alt-screen ${args}`,
				"/dev/null",
			],
			{
				cwd: "/fixture/work",
				env: { ...process.env, TERM: "xterm-256color" },
			},
		);
		tui.stdout.on("data", (bytes) => {
			screen += bytes;
			if (bytes.includes("\x1b[6n")) tui.stdin.write("\x1b[1;1R");
		});
		await expect
			.poll(() => screen.includes("STANDALONE_READY"), { timeout: 12000 })
			.toBe(true);
		return tui;
	}
	const original = await standalone('"Standalone fixture"');
	assert.match(id, /^[a-f0-9-]{36}$/);
	original.stdin.write("\x04");
	assert.equal(
		(await once(original, "exit", { signal: AbortSignal.timeout(6000) }))[0],
		0,
	);
	const tui = await standalone(`resume ${id}`);
	const config = readFileSync(`${root}/config.toml`);
	const current = `${root}/packages/app-server-daemon/current`;
	const release = readlinkSync(current);
	const settings = `${root}/app-server-daemon/settings.json`;
	assert.equal(existsSync(settings), false);
	const servers = () =>
		execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" })
			.split("\n")
			.filter((line) => line.includes("codex app-server --listen unix://"))
			.map((line) => Number.parseInt(line, 10));
	assert.deepEqual(servers(), []);
	assert.equal(readlinkSync(socket), target);
	assert.equal(existsSync(socket), false);
	const search = win.getByRole("textbox", { name: /Search name/ });
	const options = win.locator(".matches button");
	async function browse(cold = false) {
		await button("Link existing Codex").click();
		if (cold) {
			// This private namespace has no user bus. Supply an external daemon.
			await expect(win.getByText(/systemd user manager/)).toBeVisible();
			assert.deepEqual(servers(), []);
			daemon("start");
			await button("Try again").click();
		}
		// The picker mounts while the desktop is still inert. Wait for the
		// cold daemon lookup to populate it before testing the search input.
		await expect(options.first()).toBeVisible({ timeout: 13_000 });
		await search.fill(id);
		await expect(options).toHaveCount(1);
		await expect(options.first()).toContainText("Codex CLI");
	}
	await browse(true);
	const first = servers();
	assert.equal(first.length, 1);
	const version = daemon("version");
	assert.equal(version.status, "running");
	assert.equal(version.appServerVersion, version.managedCodexVersion);
	console.log("Recovered", version.cliVersion, version.appServerVersion);
	await win.screenshot({ path: "/screens/recovered.png" });
	await search.press("Escape");
	await browse();
	assert.deepEqual(servers(), first);
	assert.equal(daemon("stop").status, "stopped");
	assert.deepEqual(servers(), []);
	daemon("start");
	await search.press("Enter");
	await expect(win.getByText(/Conversation linked/)).toBeVisible({
		timeout: 8000,
	});
	const row = win.locator(".session");
	await win.locator(".older button").click();
	await expect(row).toContainText("Idle");
	await expect(row.getByRole("button").first()).toBeEnabled();
	const linked = (await cli("list")).conversations.at(-1);
	const status = await cli("status", linked.id);
	assert.equal(status.threadId, id);
	assert.equal(status.status.type, "notLoaded");
	assert.equal(replies, 1);
	screen = "";
	tui.stdin.write("\x1b[200~ContinueFixture\x1b[201~");
	await expect.poll(() => screen.includes("ContinueFixture")).toBe(true);
	tui.stdin.write("\r");
	await expect
		.poll(() => screen.includes("STANDALONE_STILL_HERE"), { timeout: 12000 })
		.toBe(true);
	tui.stdin.write("\x04");
	assert.equal(
		(await once(tui, "exit", { signal: AbortSignal.timeout(6000) }))[0],
		0,
	);

	const pids = servers();
	assert.equal(pids.length, 1);
	process.kill(pids[0], "SIGKILL");
	await expect.poll(servers).toEqual([]);
	await expect(row).toContainText("Not checked");
	await button("Conversation actions").click();
	await button("Check").click();
	await expect(win.getByText(/Session unavailable/)).toBeVisible();
	assert.deepEqual(servers(), []);
	daemon("start");
	await button("All conversations").click();
	const previous = await row.count();
	await button("+ New").click();
	await button("New Codex").click();
	// All also contains the intentionally uncertain launch from testLink.
	await expect(button("Start Codex")).toBeDisabled();
	await win.getByRole("checkbox", { name: /Start a separate/ }).check();
	await expect(button("Start Codex")).toBeEnabled();
	assert.equal(daemon("stop").status, "stopped");
	assert.deepEqual(servers(), []);
	daemon("start");
	await button("Start Codex").click();
	await expect(row).toHaveCount(previous + 1, {
		timeout: 8000,
	});
	assert.equal(servers().length, 1);
	assert.equal(readlinkSync(current), release);
	assert.deepEqual(readFileSync(`${root}/config.toml`), config);
	assert.equal(existsSync(settings), false);
	assert.equal(daemon("version").appServerVersion, managed.managedCodexVersion);
	console.log(
		"PASS cold picker, reuse, link, standalone idle, preview and start",
	);
}
