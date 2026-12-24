import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createServer as socketServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { afterEach } from "node:test";
import { promisify } from "node:util";
import { _electron, chromium, expect } from "@playwright/test";
import { serve, status } from "./fixture-core.mjs";
import { exitFixture } from "./fixture-exit.mjs";
import {
	associations,
	candidate,
	pendingTitle,
	priorityRows,
	sidebarRows,
	spaceRows,
} from "./sidebar/associations.js";

function savedTabs(db) {
	const { tabs, selected, collapsed } = JSON.parse(
		db.prepare("SELECT layout FROM frame").get().layout,
	);
	return { tabs, selected, collapsed };
}
// Fixture reads and setup can overlap an editor commit. Wait through a
// short SQLite lock without changing the application's own busy deadline.
function fixtureDatabase(path) {
	return new DatabaseSync(path, { timeout: 1000 });
}

function childOf(pid, name = "rig-core") {
	return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
		.trim()
		.split(" ")
		.map(Number)
		.find(
			(id) =>
				id &&
				existsSync(`/proc/${id}/comm`) &&
				readFileSync(`/proc/${id}/comm`, "utf8").trim() === name &&
				(name === "rig" ||
					readFileSync(`/proc/${id}/cmdline`, "utf8").split("\0")[1] ===
						"serve"),
		);
}
// A writer backing off on a SQLite lock occupies a blocking pool thread.
async function waitingForLock(pid) {
	await expect
		.poll(
			() => {
				const tasks = `/proc/${pid}/task`;
				return readdirSync(tasks).some((id) => {
					try {
						return readFileSync(join(tasks, id, "wchan"), "utf8").includes(
							"nanosleep",
						);
					} catch {
						return false;
					}
				});
			},
			{ intervals: [10, 20, 40], timeout: 2500 },
		)
		.toBe(true);
}

const fixtures = new Map();
function trial(profile, home, env) {
	if (!fixtures.has(profile) && !status(profile))
		fixtures.set(profile, serve(profile, { HOME: home, ...env }));
	return fixtures.get(profile);
}
async function stopTrial(profile, signal) {
	const service = fixtures.get(profile);
	fixtures.delete(profile);
	if (service) await service.stop(signal);
}
afterEach(async () => {
	for (const profile of fixtures.keys()) await stopTrial(profile, "SIGKILL");
});

// A cold start always shows Conversations. Reopen a restored tab as a user would.
async function reopenTab(win, index = 0) {
	await expect(win.locator(".see-dashboard")).toBeVisible();
	await win.getByRole("tab").nth(index).click();
	return win;
}

function desktop(t, main = "desktop/main.cjs") {
	const home = mkdtempSync(join(tmpdir(), "rig-editor-"));
	const profile = join(home, "profile");
	const database = join(profile, "pages.sqlite");
	mkdirSync("artifacts", { recursive: true });
	const artifacts = mkdtempSync(resolve("artifacts/desktop-"));
	console.log(artifacts);
	let app, win;
	t.after(async () => {
		if (app && app.process().exitCode === null) {
			await win
				?.screenshot({ path: join(artifacts, "failure.png"), timeout: 2000 })
				.catch(() => {});
			await exitFixture(app);
		}
		rmSync(home, { recursive: true, force: true });
	});
	async function launch(
		dir = profile,
		dataHome,
		size = [1120, 760],
		start = true,
	) {
		if (start) trial(dir ?? join(dataHome, "rig"), home);
		app = await _electron.launch({
			executablePath: resolve("node_modules/electron/dist/electron"),
			args: ["--ozone-platform=headless", "--disable-gpu", main],
			env: {
				HOME: home,
				PATH: process.env.PATH,
				RIG_PROFILE_DIR: dir ?? undefined,
				XDG_DATA_HOME: dataHome,
			},
			chromiumSandbox: true,
			timeout: 10000,
		});
		win = await app.firstWindow({ timeout: 5000 });
		win.setDefaultTimeout(4000);
		await resize(...size);
		win.on("pageerror", console.error);
		return win;
	}
	const pid = () => status(profile);
	const requestClose = () =>
		app.evaluate(({ BrowserWindow }) => {
			BrowserWindow.getAllWindows()[0].close();
		});
	async function close(quit = false) {
		const exited = once(app.process(), "exit", {
			signal: AbortSignal.timeout(6000),
		});
		if (typeof quit === "function") quit();
		else if (quit) await app.evaluate(({ app }) => app.quit());
		else await requestClose();
		assert.deepEqual(await exited, [0, null]);
		app = undefined;
	}
	const title = () => win.getByRole("textbox", { name: "Node title" });
	const body = () => win.getByRole("textbox", { name: "Markdown" });
	const rows = () => win.getByRole("navigation").locator("button.page");
	const clickNewNode = () =>
		win.getByRole("button", { name: "New node" }).first().click();
	const create = async () => {
		await clickNewNode();
		await expect(title()).toBeFocused();
	};
	const saved = () => expect(win.locator("footer output")).toHaveText("Saved");
	const retry = () => win.getByRole("button", { name: "Retry" }).click();
	const shot = (name) =>
		win.screenshot({ path: join(artifacts, `${name}.png`) });
	async function resize(width, height) {
		await app.evaluate(
			({ BrowserWindow }, size) =>
				BrowserWindow.getAllWindows()[0].setSize(...size),
			[width, height],
		);
		await expect
			.poll(() => win.evaluate(() => [innerWidth, innerHeight]))
			.toEqual([width, height]);
	}
	return {
		home,
		database,
		profile,
		launch,
		close,
		pid,
		electronPid: () => app.process().pid,
		windows: () => app.windows(),
		native: (page) => app.browserWindow(page),
		windowShot: (w, name) =>
			w.screenshot({ path: join(artifacts, `${name}.png`) }),
		async crash() {
			const child = app.process();
			const exited = once(child, "exit", { signal: AbortSignal.timeout(6000) });
			child.kill("SIGKILL");
			await exited;
			app = undefined;
		},
		evaluateHandle: (fn) => app.evaluateHandle(fn),
		requestClose,
		probe: (instance) =>
			JSON.parse(
				execFileSync(
					"/usr/bin/python3",
					[
						"-I",
						"desktop/control.py",
						profile,
						String(app.process().pid),
						JSON.stringify({
							op: instance ? "close" : "probe",
							instance,
							profile,
							release: process.cwd(),
						}),
					],
					{ encoding: "utf8" },
				),
			),
		interrupt: () => app.process().kill("SIGINT"),
		title,
		body,
		rows,
		create,
		clickNewNode,
		saved,
		retry,
		shot,
		resize,
	};
}

function desktopCheckout(t) {
	const checkout = mkdtempSync(join(tmpdir(), "rig-checkout-"));
	t.after(() => rmSync(checkout, { recursive: true, force: true }));
	mkdirSync(join(checkout, "desktop"));
	for (const file of readdirSync("desktop")) {
		if (
			file !== "rig.png" &&
			(!file.endsWith(".cjs") || file.startsWith("fixture-"))
		)
			continue;
		copyFileSync(join("desktop", file), join(checkout, "desktop", file));
	}
	return checkout;
}

test("desktop uses the physical default independently of checkout files", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const main = join(checkout, "desktop/main.cjs");
	const d = desktop(t, main);
	const data = join(d.home, "data");
	const original = join(data, "rig");
	await d.launch(null, data);
	await d.create();
	await d.title().fill("Before");
	await d.close();
	const node = join("nodes", "1");
	mkdirSync(join(original, node), { recursive: true });
	writeFileSync(join(original, node, "note"), "local file");
	const legacy = join(checkout, ".rig/desktop");
	mkdirSync(dirname(legacy));
	mkdirSync(legacy);
	writeFileSync(join(legacy, "pages.sqlite"), "untouched");
	await reopenTab(await d.launch(null, data));
	await expect(d.title()).toHaveValue("Before");
	await d.close();
	assert.equal(readFileSync(join(legacy, "pages.sqlite"), "utf8"), "untouched");
	function refused(env, reason) {
		const result = spawnSync(
			resolve("node_modules/electron/dist/electron"),
			["--ozone-platform=headless", "--disable-gpu", main],
			{
				env: {
					HOME: d.home,
					PATH: process.env.PATH,
					XDG_DATA_HOME: data,
					...env,
				},
				encoding: "utf8",
				timeout: 5000,
			},
		);
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, reason);
		assert.ok(!existsSync(d.profile));
	}
	symlinkSync(original, join(d.home, "alias"));
	refused(
		{ RIG_PROFILE_DIR: `${d.home}/alias/../profile` },
		/without \.\. components/,
	);
	refused({ RIG_PROFILE_DIR: join(d.home, "alias") }, /physical directory/);
	refused({ RIG_PROFILE: legacy }, /Unset RIG_PROFILE /);
	refused(
		{ RIG_PROFILE: legacy, RIG_PROFILE_DIR: original },
		/Unset RIG_PROFILE /,
	);
	await reopenTab(await d.launch(original, data));
	await expect(d.title()).toHaveValue("Before");
	assert.equal(
		readFileSync(join(original, node, "note"), "utf8"),
		"local file",
	);
	await d.title().fill("After");
	await d.close();
	await reopenTab(await d.launch(original));
	await expect(d.title()).toHaveValue("After");
	await d.close();
	assert.ok(!existsSync(d.profile));

	// A parent component hidden inside a link can also change which notes open.
	const nested = join(d.home, "nested");
	const second = join(nested, "profile");
	mkdirSync(join(nested, "sub"), { recursive: true });
	await d.launch(second);
	await d.create();
	await d.title().fill("Separate");
	await d.close();
	symlinkSync(join(nested, "sub"), join(d.home, "link"));
	const ambiguous = join(d.home, "rig");
	symlinkSync("link/../profile", ambiguous);
	const snapshots = [original, second].map((dir) =>
		readFileSync(join(dir, "pages.sqlite")),
	);
	refused({ RIG_PROFILE_DIR: ambiguous }, /physical directory/);
	refused({ XDG_DATA_HOME: d.home }, /physical directory/);
	for (const [index, dir] of [original, second].entries()) {
		assert.deepEqual(readFileSync(join(dir, "pages.sqlite")), snapshots[index]);
		await reopenTab(await d.launch(dir));
		await expect(d.title()).toHaveValue(index === 0 ? "After" : "Separate");
		await d.close();
	}
});

test("local pages", { timeout: 60000 }, async (t) => {
	const {
		home,
		profile,
		database,
		launch,
		close,
		pid,
		requestClose,
		title,
		body,
		rows,
		create,
		clickNewNode,
		saved,
		retry,
		shot,
		resize,
	} = desktop(t);
	let db;
	t.after(() => db?.close());
	let win = await launch();
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	assert.equal(await win.evaluate(() => typeof window.require), "undefined");
	await shot("empty");
	await win.getByRole("button", { name: "All conversations" }).click();
	const directory = win.locator(".directory");
	await directory.getByRole("button", { name: "+ New", exact: true }).click();
	for (const name of ["New Claude", "New Codex", "Link existing Codex"])
		await expect(
			directory.getByRole("button", { name, exact: true }),
		).toBeEnabled();
	await expect(directory.locator(".session")).toHaveCount(0);
	await close();
	win = await launch();
	await win.getByRole("button", { name: "All conversations" }).click();
	await expect(win.locator(".directory")).toBeVisible();
	await expect(win.getByRole("tab")).toHaveCount(0);
	await create();
	await expect(title()).toBeFocused();
	await win.keyboard.type("Refresh tokens");
	await title().press("Enter");
	await expect(body()).toBeFocused();
	const note =
		"## Token rotation\n\nKeep both tabs signed in when they refresh at the same time.\nOnly one request should rotate the token.\n\n## Checklist\n\n- [x] Reproduce with two tabs\n- [ ] Share the pending refresh promise\n- [ ] Retry the original request once\n\n## Open question\n\nShould a failed refresh sign out every tab?";
	await win.keyboard.insertText(note);
	await saved();
	db = fixtureDatabase(database);
	const stored = () =>
		db
			.prepare("SELECT title, body FROM pages ORDER BY id")
			.all()
			.map((row) => [row.title, row.body]);
	assert.deepEqual(stored(), [["Refresh tokens", note]]);
	await create();
	await title().fill("Release notes");
	await title().press("Enter");
	await win.keyboard.insertText("東京 • 42  \n");
	await rows().first().click();
	await expect(title()).toHaveValue("Refresh tokens");
	await shot("workspace");
	await resize(580, 480);
	await shot("narrow");

	db.exec("BEGIN IMMEDIATE");
	await title().fill("Release notes");
	await rows().last().click();
	await requestClose();
	await requestClose();
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(title()).toHaveValue("Release notes");
	await expect(body()).toContainText("東京");
	await rows().first().click();
	await expect(body()).toContainText("Token rotation");
	await shot("failed");
	assert.equal(stored()[0][0], "Refresh tokens");
	await body().press("Control+End");
	await win.keyboard.insertText(" ✓");
	db.exec("ROLLBACK");
	await retry();
	await saved();
	assert.equal(stored()[0][1], `${note} ✓`);

	await rows().last().click();
	await expect(body()).toContainText("東京");
	const child = pid();
	db.exec("BEGIN IMMEDIATE");
	await body().press("Control+End");
	await win.keyboard.insertText("v2");
	await waitingForLock(child);
	await win.keyboard.insertText("!");
	await stopTrial(profile, "SIGKILL");
	await expect(win.getByRole("status")).toContainText("Not saved yet");
	await expect(body()).toContainText("v2!");
	await expect(body()).toHaveCSS("opacity", "1");
	db.exec("ROLLBACK");
	trial(profile, home);
	await saved();
	await body().press("Control+End");
	await win.keyboard.insertText(" final");
	await close();
	const expected = [
		["Release notes", `${note} ✓`],
		["Release notes", "東京 • 42  \nv2! final"],
	];
	assert.deepEqual(stored(), expected);
	db.close();
	db = undefined;
	chmodSync(database, 0);
	win = await launch();
	await expect(win.getByRole("alert")).toContainText("open", { timeout: 8000 });
	chmodSync(database, 0o600);
	await expect(rows()).toHaveText(["Release notes", "Release notes"]);
	await reopenTab(win, 1);
	await expect(body()).toContainText("v2! final");
	await rows().first().click();
	await expect(body()).toContainText("✓");
	await rows().last().click();
	await expect(body()).toContainText("v2! final");
	db = fixtureDatabase(database);
	db.exec("BEGIN IMMEDIATE");
	await title().fill("Ship");
	await waitingForLock(pid());
	await title().fill("Shipping");
	await expect(win.getByRole("status")).toHaveText("Saving…");
	db.exec("ROLLBACK");
	await saved();
	assert.equal(stored()[1][0], "Shipping");
	await title().fill("Shipping now");
	await close(true);
	win = await launch();
	await expect(rows()).toHaveText(["Release notes", "Shipping now"]);
	db.exec("BEGIN IMMEDIATE");
	await clickNewNode();
	await expect(win.getByRole("alert")).toContainText(
		"Couldn’t confirm node creation",
	);
	db.exec("ROLLBACK");
	await retry();
	await expect(title()).toBeFocused();
	await title().fill("Rendering");
	await title().press("Enter");
	await win.keyboard.type("Shadow passes");
	await rows().first().click();
	await expect(title()).toHaveValue("Release notes");
	await rows().last().click();
	const lines = () => body().locator(".cm-line");
	await expect(lines()).toHaveText(["Shadow passes"]);
	await close();
	assert.deepEqual(stored().slice(2), [["Rendering", "Shadow passes"]]);
	db.close();
	db = undefined;
	win = await launch();
	await rows().last().click();
	await expect(title()).toHaveValue("Rendering");
	await expect(lines()).toHaveText(["Shadow passes"]);
	await close();
	win = await launch(join(home, "other"));
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	await resize(560, 360);
	for (let count = 1; count <= 12; count++) {
		await create();
		await expect(rows()).toHaveCount(count);
	}
	await expect(win.locator('[aria-current="page"]')).toBeInViewport({
		ratio: 1,
	});
	await close();
});

test("nested editing, retries and independent profiles", {
	timeout: 60000,
}, async (t) => {
	const first = desktop(t);
	const other = desktop(t);
	const {
		launch,
		create,
		rows,
		title,
		body,
		saved,
		retry,
		shot,
		resize,
		close,
	} = first;
	let win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	const add = async (page, kind = "child") => {
		await button(page).hover();
		await button(`Add ${kind} to ${page}`).click();
	};
	const write = async (name, text) => {
		await expect(title()).toBeFocused();
		await title().fill(name);
		await title().press("Enter");
		await expect(body()).toBeFocused();
		await win.keyboard.insertText(text);
	};
	await create();
	await write("Atlas", "Project notes");
	await create();
	await write("Workbench", "Release planning");
	await add("Atlas");
	await write("Authentication", "Sign in");
	await add("Authentication");
	const note =
		"## Token rotation\n\nKeep both tabs signed in when they refresh at the same time.\nOnly one request should rotate the token.\n\n## Checklist\n\n- [x] Reproduce with two tabs\n- [ ] Share the pending refresh promise\n- [ ] Retry the original request once";
	await write("Implementation", note);
	await add("Implementation", "sibling");
	await write("Review", "Check retries");
	await button("Collapse Authentication").click();
	await expect(title()).toHaveValue("Authentication");
	await expect(button("Review")).toHaveCount(0);
	await expect(button("Expand Authentication")).toBeFocused();
	await shot("collapsed");
	await button("Expand Authentication").press("Enter");
	await expect(button("Review")).toBeVisible();
	await add("Workbench");
	await write("Implementation", "Build packages");
	await saved();
	const names = [
		"Atlas",
		"Authentication",
		"Implementation",
		"Review",
		"Workbench",
		"Implementation",
	];
	await expect(rows()).toHaveText(names);
	const same = () => button("Implementation");
	await same().first().click();
	await expect(body()).toContainText("Token rotation");
	await win.mouse.move(520, 50);
	await button("Workbench").focus();
	await win.keyboard.press("Tab");
	await expect(button("Add sibling to Workbench")).toBeFocused();
	await button("Review").hover();
	await expect(same().first()).toHaveAttribute("aria-current", "page");
	await shot("states");
	await body().focus();
	await win.mouse.move(520, 50);
	await shot("tree");
	await resize(580, 480);
	await shot("tree-narrow");

	const db = fixtureDatabase(first.database);
	t.after(() => db.close());
	const data = () =>
		db
			.prepare("SELECT id,parent_id,title,body FROM pages ORDER BY id")
			.all()
			.map(Object.values);
	const second = await other.launch();
	await expect(second.getByRole("heading")).toHaveText("No conversations yet");
	assert.notEqual(first.pid(), other.pid());
	db.exec("BEGIN IMMEDIATE");
	await body().press("Control+End");
	await win.keyboard.insertText(" locked");
	await button("Collapse Atlas").click();
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(button("Atlas")).toHaveAttribute("aria-current", "page");
	await button("Expand Atlas").click();
	await same().first().click();
	await expect(same().first()).toHaveAttribute("aria-current", "page");
	await expect(body()).toContainText("locked");
	await shot("tree-failed");
	assert.equal(data()[3][3], note);
	await other.create();
	await other.title().fill("Atlas");
	await other.title().press("Enter");
	await second.keyboard.insertText("Unrelated profile");
	await other.saved();
	db.exec("ROLLBACK");
	await retry();
	await saved();
	await other.close();
	await reopenTab(await other.launch());
	await expect(other.rows()).toHaveText(["Atlas"]);
	await expect(other.body()).toHaveText("Unrelated profile");
	await other.close();

	// Switch editors before the previous draft has drained.
	async function append(row, text) {
		await row.click();
		await expect(row).toHaveAttribute("aria-current", "page");
		await body().press("Control+End");
		await expect(body()).toBeFocused();
		await win.keyboard.insertText(text);
	}
	for (let i = 0; i < 3; i++) {
		await append(same().last(), "B");
		await append(same().first(), "A");
	}
	await close();
	const expected = [
		[1, null, "Atlas", "Project notes"],
		[2, null, "Workbench", "Release planning"],
		[3, 1, "Authentication", "Sign in"],
		[4, 3, "Implementation", `${note} lockedAAA`],
		[5, 3, "Review", "Check retries"],
		[6, 2, "Implementation", "Build packagesBBB"],
	];
	assert.deepEqual(data(), expected);
	win = await launch();
	await expect(rows()).toHaveText(names);
	await same().last().click();
	await expect(body()).toHaveText("Build packagesBBB");
	await same().first().click();
	await expect(body()).toContainText("lockedAAA");
	await button("Collapse Workbench").click();
	await expect(same()).toHaveCount(1);
	db.exec("BEGIN IMMEDIATE");
	await add("Workbench");
	await expect(win.getByRole("alert")).toContainText(
		"Couldn’t confirm node creation",
	);
	await title().fill("Revised");
	await expect(win.getByRole("alert")).toContainText("save");
	db.exec("ROLLBACK");
	await retry();
	await expect(win.getByRole("alert")).toContainText(
		"Couldn’t confirm node creation",
	);
	await retry();
	await write("Release notes", "Publish");
	await close();
	expected[3][2] = "Revised";
	assert.deepEqual(data(), [...expected, [7, 2, "Release notes", "Publish"]]);
});

function seedTree(t, profile, database, pages) {
	mkdirSync(profile);
	fixtureRequest(dirname(profile), database, { op: "list" });
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	const insert = db.prepare(
		"INSERT INTO pages (id,token,title,body,parent_id,position,deleted) VALUES (?,?,?,?,?,?,?)",
	);
	for (const [
		id,
		token,
		title,
		body,
		parent,
		position = id,
		deleted = null,
	] of pages)
		insert.run(id, token, title, body, parent, position, deleted);
	return db;
}

async function confirmDelete(win) {
	await win
		.getByRole("dialog", { name: "Confirm deletion" })
		.getByRole("button", { name: "Delete", exact: true })
		.click();
}

test("Node actions routes shortcuts to the invoking row and returns focus", async (t) => {
	const { launch, rows, profile, database, title, body, close, shot } =
		desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Atlas", "Notes", null],
		[2, "b", "Review", "", null],
		[3, "c", "Draft", "", null],
	]);
	const win = await launch();
	const middle = win.locator("#page-2");
	await rows().last().click();
	await rows().first().click();
	const menu = win.getByRole("dialog", { name: "Node actions" });
	async function shortcut(key) {
		await middle.click({ button: "right" });
		await expect(menu).toBeVisible();
		await win.keyboard.press(key);
		await expect(menu).toHaveCount(0);
	}
	await shortcut("Alt+ArrowDown");
	await expect(rows()).toHaveText(["Atlas", "Draft", "Review"]);
	await expect(middle).toBeFocused();
	await win.keyboard.press("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Atlas", "Review", "Draft"]);
	await shortcut("Alt+ArrowRight");
	const parent = () =>
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id;
	await expect.poll(parent).toBe(1);
	await expect(middle).toBeFocused();
	await shortcut("Alt+ArrowLeft");
	await expect.poll(parent).toBe(null);
	await expect(middle).toBeFocused();
	await shortcut("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Review", "Atlas", "Draft"]);
	await shortcut("Delete");
	await expect(
		win.getByRole("heading", { name: "Delete 1 node?" }),
	).toBeVisible();
	await expect(win.getByRole("button", { name: "Cancel" })).toBeFocused();
	await win.keyboard.press("Delete");
	await shot("delete-one");
	await win.keyboard.press("Escape");
	await expect(middle).toBeFocused();
	await expect(title()).toHaveValue("Atlas");
	await expect(rows()).toHaveText(["Review", "Atlas", "Draft"]);
	await title().press("Home");
	await win.keyboard.press("Delete");
	await expect(title()).toHaveValue("tlas");
	await body().press("Control+Home");
	await win.keyboard.press("Delete");
	await expect(body()).toHaveText("otes");
	await close();
});

test("collapsed deletion requires the exact confirmed pages even after refresh", async (t) => {
	const { home, launch, rows, profile, database, title, close, shot, resize } =
		desktop(t);
	const name = `Research ${"notes ".repeat(12).trim()}`;
	const db = seedTree(t, profile, database, [
		[1, "a", "Atlas", "Notes", null],
		[2, "b", name, "", null],
		[3, "c", "Draft", "", 2],
		[4, "d", "Ideas", "", 3],
	]);
	const win = await launch();
	await win.locator("#page-1").click();
	await resize(580, 420);
	const root = win.locator("#page-2");
	await win.getByRole("button", { name: `Collapse ${name}` }).click();
	await root.click({ button: "right" });
	await win.getByRole("button", { name: /Delete subtree/ }).click();
	const heading = win.getByRole("dialog").getByRole("heading");
	await expect(heading).toHaveText("Delete 3 nodes?");
	await shot("delete-branch");
	await win.getByRole("button", { name: "Cancel" }).click();
	await expect(root).toBeFocused();
	await expect(rows()).toHaveCount(2);
	await expect(title()).toHaveValue("Atlas");
	await expect(rows().first()).toHaveAttribute("aria-current", "page");
	await win.keyboard.press("Delete");
	await expect(heading).toHaveText("Delete 3 nodes?");
	fixtureRequest(home, database, { op: "create", token: "late", parent: 4 });
	fixtureRequest(home, database, {
		op: "create",
		token: "sentinel",
		parent: null,
	});
	await expect(win.locator("#page-6")).toHaveCount(1);
	await expect(heading).toHaveText("Delete 3 nodes?");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("Nothing deleted");
	await shot("stale");
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL").get().n,
		6,
	);
	await expect(root).toBeFocused();
	await win.keyboard.press("Delete");
	await expect(heading).toHaveText("Delete 4 nodes?");
	await confirmDelete(win);
	await expect(rows()).toHaveText(["Atlas", "Untitled"]);
	await expect(title()).toHaveValue("Atlas");
	await win.keyboard.press("Control+z");
	await expect(root).toBeFocused();
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL").get().n,
		6,
	);
	await close();
});

test("retry cannot expand a confirmed deletion", async (t) => {
	const { home, profile, database, launch, rows, close } = desktop(t);
	const db = seedTree(t, profile, database, [[1, "a", "Atlas", "", null]]);
	const win = await launch();
	await expect(rows()).toHaveCount(1);
	db.exec(
		"CREATE TRIGGER reject_delete BEFORE UPDATE OF deleted ON pages BEGIN SELECT RAISE(ABORT,'blocked'); END",
	);
	await rows().first().press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("deletion");
	db.exec("DROP TRIGGER reject_delete");
	fixtureRequest(home, database, { op: "create", token: "late", parent: 1 });
	await expect(rows()).toHaveCount(2);
	await expect(win.getByRole("button", { name: "Retry" })).toHaveCount(0);
	await expect(win.getByRole("alert")).toContainText("deletion");
	await win.getByRole("button", { name: "Dismiss" }).click();
	await expect(rows()).toHaveText(["Atlas", "Untitled"]);
	await close();
});

test("keyboard moves keep the focused row within the scrolling sidebar", async (t) => {
	const { launch, rows, resize, shot, close, profile, database } = desktop(t);
	seedTree(t, profile, database, [
		[1, "a", "Atlas", "", null],
		[2, "b", "Workbench", "", null],
		...Array.from({ length: 34 }, (_, i) => [
			i + 3,
			String(i),
			`Note ${i + 1}`,
			"",
			2,
		]),
	]);
	const win = await launch();
	await resize(1150, 740);
	const atlas = win.locator("#page-1");
	await expect(rows()).toHaveCount(36);
	await atlas.click();
	async function move(direction, position) {
		// Send to the actual focus target. Locator actions could scroll it into view.
		await win.keyboard.press(`Alt+Arrow${direction}`);
		await expect(position).toHaveAttribute("id", "page-1");
		await expect(atlas).toBeFocused();
		await expect(atlas).toHaveAttribute("aria-current", "page");
		await shot(`move-${direction.toLowerCase()}`);
		const bounds = await atlas.evaluate((button) => {
			const row = button.closest(".row").getBoundingClientRect();
			const nav = button.closest("nav").getBoundingClientRect();
			return {
				top: row.top,
				bottom: row.bottom,
				start: nav.top,
				end: nav.bottom,
			};
		});
		assert.ok(
			bounds.top >= bounds.start && bounds.bottom <= bounds.end,
			JSON.stringify(bounds),
		);
	}
	await move("Down", rows().last());
	await move("Up", rows().first());
	await close();
});

test("shrinking the window keeps the Go to anything highlight and focused tree row visible", async (t) => {
	const d = desktop(t);
	seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 39 }, (_, i) => [
			i + 1,
			String(i),
			`Note ${i + 1}`,
			"",
			null,
		]),
	);
	const win = await d.launch(d.profile, undefined, [1260, 840]);
	await expect(d.rows()).toHaveCount(39);
	await win.keyboard.press("Control+k");
	const results = win.locator(".matches button");
	await win.locator(".finder input").fill("Note");
	await expect(results).toHaveCount(39);
	await win.keyboard.press("ArrowUp");
	const highlight = win.locator(".matches .highlight");
	await expect(highlight.locator("small")).toHaveText("#39");
	await expect(highlight).toBeInViewport();
	await d.resize(560, 360);
	await expect(highlight).toBeInViewport({ ratio: 1 });
	await expect(highlight.locator("small")).toHaveText("#39");
	await expect(win.locator(".finder input")).toBeFocused();

	// Tab through Close and the first result. Enter acts on the focused button.
	await d.resize(1260, 840);
	await win.keyboard.press("Tab");
	await win.keyboard.press("Tab");
	await win.keyboard.press("Tab");
	const second = results.nth(1);
	await expect(second).toBeFocused();
	await d.resize(560, 360);
	await expect(second).toBeInViewport({ ratio: 1 });
	await expect(highlight).toBeFocused();
	await win.keyboard.press("Enter");
	await expect(win.locator("#page-2")).toHaveAttribute("aria-current", "page");

	await d.resize(1260, 840);
	// Keyboard focus can be on a different page than the open editor.
	const last = win.locator("#page-39");
	await last.focus();
	await expect(last).toBeInViewport();
	await d.resize(560, 360);
	await expect(win.locator('.row[data-id="39"]')).toBeInViewport({ ratio: 1 });
	await expect(last).toBeFocused();
	await expect(win.locator("#page-2")).toHaveAttribute("aria-current", "page");
	await d.close();
});

test("move, delete and recover ordered subtrees", {
	timeout: 60000,
}, async (t) => {
	const {
		profile,
		database,
		launch,
		close,
		shot,
		rows,
		title,
		body,
		create,
		saved,
		retry,
		requestClose,
		resize,
	} = desktop(t);
	const original = [
		[1, "a", "Atlas", "Overview", null],
		[3, "b", "Workbench", "Projects", null],
		[4, "c", "Review", "Original", 1],
		[6, "d", "Notes", "Initial", 4],
		[9, "e", "Review", "Other", 3],
		[10, "f", "Drafts", "Ideas", null],
	];
	const db = seedTree(t, profile, database, original);
	const all = () =>
		db
			.prepare("SELECT id,token,title,body,parent_id FROM pages ORDER BY id")
			.all()
			.map(Object.values);
	let win = await launch();
	await win.locator("button.page").first().click();
	const row = (id) => win.locator(`#page-${id}`);
	const order = async (...ids) =>
		expect
			.poll(() =>
				rows().evaluateAll((nodes) => nodes.map((n) => Number(n.id.slice(5)))),
			)
			.toEqual(ids);
	const drag = async (from, to, y = 14) =>
		row(from).dragTo(row(to), { targetPosition: { x: 12, y } });
	const undo = () => win.getByRole("button", { name: /Undo deletion/ });
	await order(1, 4, 6, 3, 9, 10);
	assert.deepEqual(all(), original);
	await row(6).click();
	await expect(body()).toHaveText("Initial");
	await body().press("Control+End");
	await win.keyboard.insertText(" edits");
	await row(4).hover();
	await win.mouse.down();
	const target = await row(3).boundingBox();
	await win.mouse.move(target.x + 14, target.y + 14, { steps: 8 });
	await win.mouse.move(target.x + 16, target.y + 14);
	await expect(win.locator('[data-drop="inside"]')).toHaveAttribute(
		"data-id",
		"3",
	);
	await shot("drag");
	await win.mouse.up();
	await order(1, 3, 9, 4, 6, 10);
	await expect(row(4)).toBeFocused();
	await expect(row(6)).toHaveAttribute("aria-current", "page");
	original[2][4] = 3;
	original[3][3] = "Initial edits";
	assert.deepEqual(all(), original);
	await drag(3, 6);
	await drag(4, 6, 2);
	await order(1, 3, 9, 4, 6, 10);
	await drag(4, 9, 2);
	await order(1, 3, 4, 6, 9, 10);
	await drag(4, 1, 26);
	await order(1, 4, 6, 3, 9, 10);
	await row(4).press("Alt+ArrowDown");
	await order(1, 3, 9, 4, 6, 10);
	await row(4).press("Alt+ArrowRight");
	await expect.poll(() => all()[2][4]).toBe(3);
	await expect(
		win.locator("li:has(> .row > #page-3) > ul > li > .row > #page-4"),
	).toBeVisible();
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"false",
	);
	await row(4).press("Alt+ArrowUp");
	await order(1, 3, 4, 6, 9, 10);
	await row(4).press("Alt+ArrowLeft");
	await order(1, 3, 9, 4, 6, 10);
	await row(4).click({ button: "right" });
	const menu = () => win.getByRole("dialog");
	await expect(menu()).toBeVisible();
	await shot("menu");
	await resize(560, 360);
	await expect(menu()).toBeInViewport({ ratio: 1 });
	await resize(1120, 760);
	await menu()
		.getByRole("button", { name: /Indent/ })
		.click();
	await expect.poll(() => all()[2][4]).toBe(3);
	await close();
	win = await launch();
	await order(1, 3, 9, 4, 6, 10);
	assert.deepEqual(all(), original);
	await row(6).click();
	await expect(body()).toHaveText("Initial edits");
	await shot("moved");
	await row(4).press("Shift+F10");
	await menu()
		.getByRole("button", { name: /Delete subtree/ })
		.click();
	await confirmDelete(win);
	await order(1, 3, 9, 10);
	await expect(row(10)).toBeFocused();
	await expect(title()).toHaveValue("Drafts");
	await shot("undo");
	await close();
	win = await launch();
	await order(1, 3, 9, 10);
	await undo().click();
	await order(1, 3, 9, 4, 6, 10);
	await expect(row(4)).toBeFocused();
	assert.deepEqual(all(), original);
	await resize(580, 420);
	await row(9).press("Delete");
	await confirmDelete(win);
	await order(1, 3, 4, 6, 10);
	await expect(row(4)).toBeFocused();
	await row(4).press("Control+z");
	await order(1, 3, 9, 4, 6, 10);
	await expect(row(9)).toBeFocused();
	await row(9).click({ button: "right" });
	await shot("menu-narrow");
	await win.keyboard.press("Escape");
	await expect(menu()).toHaveCount(0);

	db.exec("BEGIN IMMEDIATE");
	await row(9).press("Alt+ArrowDown");
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	await requestClose();
	await expect(win.getByRole("alert")).toContainText("move");
	await order(1, 3, 9, 4, 6, 10);
	await shot("failed-move");
	db.exec("ROLLBACK");
	await retry();
	await order(1, 3, 4, 6, 9, 10);
	await row(6).click();
	await expect(body()).toHaveText("Initial edits");
	db.exec("BEGIN IMMEDIATE");
	await body().press("Control+End");
	await win.keyboard.insertText(" pending");
	await row(4).press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(body()).toContainText("pending");
	await order(1, 3, 4, 6, 9, 10);
	db.exec("ROLLBACK");
	await retry();
	await saved();
	db.exec("BEGIN IMMEDIATE");
	await row(4).press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("deletion");
	await order(1, 3, 4, 6, 9, 10);
	db.exec("ROLLBACK");
	await retry();
	await order(1, 3, 9, 10);
	db.exec("BEGIN IMMEDIATE");
	await undo().click();
	await expect(win.getByRole("alert")).toContainText("restore");
	await order(1, 3, 9, 10);
	db.exec("ROLLBACK");
	await retry();
	await order(1, 3, 4, 6, 9, 10);
	original[3][3] += " pending";
	assert.deepEqual(all(), original);
	await row(3).press("Delete");
	await confirmDelete(win);
	await order(1, 10);
	await row(10).press("Delete");
	await confirmDelete(win);
	await order(1);
	await expect(row(1)).toBeFocused();
	await row(1).press("Delete");
	await confirmDelete(win);
	await order();
	await expect(win.locator("#new-page")).toBeFocused();
	await win.keyboard.press("Control+z");
	await order(1);
	await create();
	await expect(title()).toBeFocused();
	await undo().click();
	await order(1, 10, 11);
	await undo().click();
	await order(1, 3, 4, 6, 9, 10, 11);
	await close();
});

test("only the space below the tree accepts a root-end drop", async (t) => {
	const { launch, create, title, rows, close, resize } = desktop(t);
	let win = await launch();
	await resize(580, 360);
	await create();
	await title().fill("Atlas");
	const nav = () => win.getByRole("navigation");
	const root = () => win.locator("#page-1");
	await root().hover();
	await win.getByRole("button", { name: "More actions for Atlas" }).click();
	await win.getByRole("button", { name: "Add child", exact: true }).click();
	await expect(title()).toHaveValue("");
	await title().fill("Child");
	for (let i = 0; i < 10; i++) {
		await create();
		await expect(rows()).toHaveCount(i + 3);
	}
	await nav().evaluate((el) => {
		el.scrollTop = 0;
	});
	const child = win.locator("#page-2");
	const y = (await child.boundingBox()).y - (await nav().boundingBox()).y + 14;
	await root().hover();
	await win.mouse.down();
	const box = await nav().boundingBox();
	await win.mouse.move(box.x + 3, box.y + y, { steps: 8 });
	await win.mouse.move(box.x + 4, box.y + y);
	await expect(nav()).not.toHaveAttribute("data-end", "true");
	await win.mouse.up();
	await close();
	win = await launch();
	await expect(rows().first()).toHaveText("Atlas");

	const space = await nav().boundingBox();
	const tree = await nav().locator("ul").first().boundingBox();
	const bottom = tree.y + tree.height - space.y;
	assert.ok(bottom < space.height);
	await root().dragTo(nav(), {
		targetPosition: { x: 50, y: (bottom + space.height) / 2 },
	});
	await expect(rows().last()).toHaveText("Child");
	await expect(rows().nth(10)).toHaveText("Atlas");
	await close();
});

test("page menu cannot target a pending deletion", async (t) => {
	const { launch, create, title, saved, rows, database, close } = desktop(t);
	const win = await launch();
	for (const name of ["A", "B"]) {
		await create();
		await expect(title()).toBeFocused();
		await title().fill(name);
		await saved();
	}
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec("BEGIN IMMEDIATE");
	await rows().first().press("Delete");
	await confirmDelete(win);
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	await expect(rows().first()).toBeFocused();
	await win.keyboard.press("Shift+F10");
	await expect(win.getByRole("dialog")).toHaveCount(0);
	await rows().first().click({ button: "right" });
	db.exec("ROLLBACK");
	await expect(rows()).toHaveText(["B"]);
	await expect(win.getByRole("dialog")).toHaveCount(0);
	await expect(rows().first()).toBeFocused();
	const editor = win.getByRole("textbox", { name: "Markdown" });
	await editor.focus();
	await win.keyboard.insertText("Temporary");
	await expect(editor).toHaveText("Temporary");
	await editor.press("Control+z");
	await expect(editor.locator(".cm-placeholder")).toBeVisible();
	await expect(rows()).toHaveText(["B"]);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(rows()).toHaveText(["A", "B"]);
	await close();
});

test("Go to anything ranks exact and partial page numbers before matching titles", async (t) => {
	const { launch, profile, database, title, close, shot } = desktop(t);
	seedTree(t, profile, database, [
		[1, "a", "Release 17", "", null, 0],
		[1170, "b", "Follow-up", "", 1, 1],
		[117, "c", "Research", "", 1, 2],
		[170, "d", "Updates 17", "", 1, 3],
		[17, "e", "Plan", "", 1, 4],
	]);
	const win = await launch();
	await win.getByRole("button", { name: "Collapse Release 17" }).click();
	await win.keyboard.press("Control+k");
	const input = win.getByRole("dialog").getByRole("textbox");
	const ids = win.locator(".matches small");
	const selected = win.locator(".matches .highlight small");
	await input.fill("17");
	await expect(ids).toHaveText(["#17", "#170", "#117", "#1170", "#1"]);
	await expect(selected).toHaveText("#17");
	await input.press("ArrowDown");
	await expect(selected).toHaveText("#170");
	await input.fill("#17");
	await expect(ids).toHaveText(["#17", "#170", "#117", "#1170"]);
	await expect(selected).toHaveText("#17");
	await shot("page-number");
	await input.press("Enter");
	await expect(title()).toHaveValue("Plan");
	await close();
});

test("tabs, Go to anything and history track moved descendants across restart and undo", async (t) => {
	const { launch, profile, database, title, body, resize, shot, close } =
		desktop(t);
	const label = "Implementation and verification";
	const db = seedTree(t, profile, database, [
		[1, "a", "Atlas", "overview", null],
		[2, "b", label, "Tokens", 1],
		[3, "c", "Session audit", "Race", 2],
		[4, "d", "Workbench", "Planning", null],
		[5, "e", label, "Packaging", 4],
		[6, "f", "Personal", "Independent", null],
		[7, "g", "Reading list", "Links", 6],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const tabs = () => win.getByRole("tab");
	const row = (id) => win.locator(`#page-${id}`);
	const button = (name) => win.getByRole("button", { name, exact: true });
	const selected = async (id, text) => {
		await expect(row(id)).toHaveAttribute("aria-current", "page");
		await expect(body()).toHaveText(text);
		await expect(win.getByRole("tab", { selected: true })).toHaveAttribute(
			"title",
			new RegExp(`#${id}$`),
		);
		await expect(win.locator(".tab.current")).toBeInViewport({ ratio: 1 });
	};
	await row(3).click({ button: "middle" });
	await row(3).click({ button: "middle" });
	await expect(tabs()).toHaveText(["Atlas", "Session audit"]);
	await selected(1, "overview");
	await button("Collapse Personal").click();
	await button("Collapse Workbench").click();
	await body().focus();
	await win.keyboard.press("Control+k");
	const input = () => win.getByRole("textbox", { name: "Go to a space" });
	await expect(input()).toBeFocused();
	await input().fill("IMPLE");
	const results = () => win.getByRole("dialog").locator(".matches button");
	await expect(results()).toHaveCount(2);
	await expect(results().last()).toContainText("Workbench");
	await win.keyboard.press("ArrowDown");
	await shot("quick-open");
	await win.keyboard.press("Enter");
	await selected(5, "Packaging");
	await row(2).click();
	await button("Back").click();
	await selected(5, "Packaging");
	await button("Back").click();
	await selected(1, "overview");
	await button("Forward").click();
	await selected(5, "Packaging");
	await button("Forward").click();
	await selected(2, "Tokens");
	await button("Back").click();
	await tabs().nth(1).click();
	await selected(3, "Race");
	await expect(button("Forward")).toBeDisabled();
	await title().fill("Session reliability");
	await row(2).press("Alt+ArrowLeft");
	await expect(win.getByRole("tab", { selected: true })).toHaveAttribute(
		"title",
		/^Implementation and verification.*Session reliability · #3$/,
	);
	await selected(3, "Race");
	await expect(tabs()).toHaveText([
		"Atlas",
		"Session reliability",
		label,
		label,
	]);
	await shot("tabs");
	await resize(560, 360);
	await tabs().last().click();
	await selected(2, "Tokens");
	await shot("tabs-narrow");
	await row(3).click();
	await button("Go to anything").click();
	await input().fill("reading");
	await expect(results()).toHaveCount(1);
	await shot("search-narrow");
	await win.keyboard.press("Escape");
	await close();
	for (let i = 0; i < 2; i++) {
		win = await reopenTab(await launch(), 1);
		await selected(3, "Race");
		await expect(title()).toHaveValue("Session reliability");
		await expect(tabs()).toHaveText([
			"Atlas",
			"Session reliability",
			label,
			label,
		]);
		await expect(button("Expand Personal")).toBeVisible();
		await expect(row(7)).toHaveCount(0);
		if (i === 0) await close();
	}
	await row(2).press("Delete");
	await confirmDelete(win);
	await expect(tabs()).toHaveText(["Atlas", label, "Workbench"]);
	await selected(4, "Planning");
	await button("Go to anything").click();
	await input().fill("Session reliability");
	await expect(results()).toHaveCount(0);
	await win.keyboard.press("Escape");
	await close();
	win = await launch();
	await expect(tabs()).toHaveText(["Atlas", label, "Workbench"]);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await selected(2, "Tokens");
	await expect(tabs()).toHaveText([
		"Atlas",
		"Session reliability",
		label,
		label,
		"Workbench",
	]);
	await tabs().nth(1).click();
	await selected(3, "Race");
	await tabs().nth(2).click();
	await selected(5, "Packaging");
	await win.keyboard.press("Control+w");
	await selected(2, "Tokens");
	await close();
	assert.equal(
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id,
		null,
	);
});

test("a rejected save stays paused after a window crash, including later typing", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [[1, "a", "Saved", "", null]]);
	db.exec(
		"CREATE TRIGGER failed BEFORE UPDATE OF title ON pages BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	let win = await d.launch();
	await d.rows().first().click();
	assert.equal(
		await win.evaluate(() =>
			window.pages.save({ id: 1, revision: 1, title: "Two\nlines", body: "" }),
		),
		"rejected",
	);
	await d.title().fill("Rejected");
	await expect(win.getByRole("alert")).toContainText("Last save rejected");
	await d.title().fill("Later");
	const file = join(d.profile, ".draft-1.json");
	await expect
		.poll(() => JSON.parse(readFileSync(file)).latest.title)
		.toBe("Later");
	await d.crash();
	db.exec("DROP TRIGGER failed");
	win = await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("Later");
	await expect(win.getByRole("alert")).toContainText("Last save rejected");
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Saved");
	await d.retry();
	await d.saved();
	await d.close();
	assert.equal(existsSync(file), false);
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Later");
});

test("failed drafts survive switching, closing tabs and partial retry", async (t) => {
	const {
		launch,
		profile,
		database,
		rows,
		title,
		body,
		resize,
		shot,
		close,
		retry,
		requestClose,
		saved,
	} = desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Notes", "First", null],
		[2, "b", "Notes", "Second", null],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const alert = () => win.getByRole("alert");
	const data = () =>
		db
			.prepare("SELECT title,body FROM pages ORDER BY id")
			.all()
			.map(Object.values);
	await resize(560, 360);
	await expect(rows()).toHaveCount(2);
	db.exec("BEGIN IMMEDIATE");
	await title().fill("Release notes");
	await rows().last().click();
	await expect(body()).toHaveText("Second");
	await expect(alert()).toContainText("save");
	await title().fill("Release notes");
	await body().press("Control+End");
	await win.keyboard.insertText(" B");
	await expect(alert().locator(".failed-page")).toHaveCount(2);
	await rows().first().click();
	await body().press("Control+End");
	await win.keyboard.insertText(" A");
	await shot("drafts");
	await win.keyboard.press("Control+w");
	await expect(body()).toHaveText("Second B");
	await requestClose();
	await expect(alert().getByRole("button", { name: "Retry" })).toBeEnabled();
	assert.deepEqual(data(), [
		["Notes", "First"],
		["Notes", "Second"],
	]);
	db.exec(
		`ROLLBACK; CREATE TRIGGER fail_first BEFORE UPDATE ON pages WHEN OLD.id=1 BEGIN SELECT RAISE(ABORT,'first locked'); END;`,
	);
	await retry();
	await expect.poll(data).toEqual([
		["Notes", "First"],
		["Release notes", "Second B"],
	]);
	await expect(alert().locator(".failed-page")).toHaveCount(1);
	await title().fill("Second saved");
	await expect.poll(() => data()[1]).toEqual(["Second saved", "Second B"]);
	await expect(alert().locator(".failed-page")).toHaveCount(1);
	await alert().locator(".failed-page").click();
	await expect(body()).toHaveText("First A");
	await title().fill("Release notes A");
	db.exec("DROP TRIGGER fail_first");
	await retry();
	await saved();
	await close();
	win = await reopenTab(await launch(), 1);
	await expect(body()).toHaveText("First A");
	await expect(title()).toHaveValue("Release notes A");
	await rows().last().click();
	await expect(body()).toHaveText("Second B");
	await close();
	assert.deepEqual(data(), [
		["Release notes A", "First A"],
		["Second saved", "Second B"],
	]);
});

test("first frame load repeats before save and leaves the rollback layout alone", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "aa", "First", "A", null],
		[2, "bb", "Second", "B", null],
	]);
	const prior = JSON.stringify({ tabs: [2, 1], selected: 1, collapsed: [2] });
	db.prepare("INSERT INTO workspace VALUES(1,?)").run(prior);
	for (let i = 0; i < 3; i++) {
		const win = await d.launch();
		await expect(win.getByRole("tab")).toHaveText(
			i === 2 ? ["First"] : ["Second", "First"],
		);
		if (i === 0) {
			await d.crash();
			assert.equal(db.prepare("SELECT count(*) AS n FROM frame").get().n, 0);
		} else {
			if (i === 1)
				await win.getByRole("button", { name: "Close Second" }).click();
			await d.close();
		}
		assert.equal(
			db.prepare("SELECT layout FROM workspace").get().layout,
			prior,
		);
	}
});

test("create and layout commits survive lost confirmations and retry", async (t) => {
	const normal = desktop(t);
	const main = join(normal.home, "drop-replies.cjs");
	// Run the real handlers, losing only the first successful reply of each kind.
	writeFileSync(
		main,
		`
const { ipcMain } = require("electron");
const handle = ipcMain.handle.bind(ipcMain);
const drop = new Set(["create", "remember"]);
ipcMain.handle = (channel, handler) => {
 if (!drop.has(channel)) return handle(channel, handler);
 return handle(channel, async (...args) => {
  const result = await handler(...args);
  if (drop.delete(channel)) throw new Error("Lost reply");
  return result;
 });
};
require(${JSON.stringify(resolve("desktop/main.cjs"))});
`,
	);
	const d = desktop(t, main);
	const db = seedTree(t, d.profile, d.database, [
		[1, "root", "Atlas", "", null],
	]);
	const win = await d.launch();
	await d.rows().first().click();
	const alert = win.getByRole("alert");
	await d.resize(560, 360);
	await d.rows().first().hover();
	await win.getByRole("button", { name: "More actions for Atlas" }).click();
	await win.getByRole("button", { name: "Add child", exact: true }).click();
	await expect(alert).toContainText("Couldn’t confirm node creation");
	await expect(d.rows()).toHaveText(["Atlas", "Untitled"]);
	const pages = () =>
		db.prepare("SELECT id,token,parent_id FROM pages ORDER BY id").all();
	const committed = pages();
	assert.equal(committed.length, 2);
	assert.equal(committed[1].parent_id, 1);
	await alert.getByRole("button", { name: "Dismiss" }).click();
	await d.rows().last().click();
	await expect(d.rows()).toHaveText(["Atlas", "Untitled"]);
	assert.deepEqual(pages(), committed);
	await d.saved();

	await d.requestClose();
	await expect(alert).toContainText("Couldn’t confirm layout save");
	const layout = () => savedTabs(db);
	assert.deepEqual(layout(), { tabs: [1, 2], selected: 2, collapsed: [] });
	await d.rows().first().click();
	await d.retry();
	await d.saved();
	assert.deepEqual(layout(), { tabs: [1, 2], selected: 1, collapsed: [] });
	await d.close();

	const reopened = await reopenTab(await normal.launch(d.profile));
	await expect(reopened.getByRole("tab")).toHaveText(["Atlas", "Untitled"]);
	await expect(normal.title()).toHaveValue("Atlas");
	assert.deepEqual(pages(), committed);
	await normal.close();
});

test("close veto and failed startup preserve prior layout", async (t) => {
	const { launch, profile, database, rows, body, close, requestClose, retry } =
		desktop(t);
	const db = seedTree(t, profile, database, [
		[8, "a", "Atlas", "Original", null, 1],
		[1, "b", "Plan", "Later", null, 2],
		[4, "c", "Child", "Draft", 8, 1],
		[3, "d", "Lost", "Undo", 8, 2, 1],
	]);
	const data = () => db.prepare("SELECT * FROM pages ORDER BY id").all();
	const before = data();
	let win = await launch();
	await win.locator("button.page").first().click();
	await expect(body()).toHaveText("Original");
	await rows().nth(1).click();
	db.exec("BEGIN IMMEDIATE");
	await requestClose();
	await expect(win.getByRole("alert")).toContainText(
		"Couldn’t confirm layout save",
	);
	await rows().last().click();
	db.exec("ROLLBACK");
	await retry();
	await expect(win.getByRole("alert")).toHaveCount(0);
	assert.deepEqual(savedTabs(db), {
		tabs: [8, 4, 1],
		selected: 1,
		collapsed: [],
	});
	await close();
	assert.deepEqual(data(), before);
	chmodSync(database, 0);
	win = await launch();
	await expect(win.getByRole("alert")).toContainText("open");
	chmodSync(database, 0o600);
	await close(false, true);
	win = await reopenTab(await launch(), 2);
	await expect(win.getByRole("tab")).toHaveText(["Atlas", "Child", "Plan"]);
	await expect(body()).toHaveText("Later");
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(body()).toHaveText("Undo");
	for (let i = 3; i >= 0; i--) {
		await win.keyboard.press("Control+w");
		await expect(win.getByRole("tab")).toHaveCount(i);
	}
	await close();
	win = await launch();
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	await expect(win.getByRole("tab")).toHaveCount(0);
	await rows().first().click({ button: "middle" });
	await expect(win.locator(".see-dashboard")).toBeVisible();
	await win.getByRole("tab").click();
	await expect(body()).toHaveText("Original");
	await close();
});

test("Back skips deleted entries and the page already shown as fallback", async (t) => {
	const { launch, profile, database, rows, body, close } = desktop(t);
	seedTree(t, profile, database, [
		[1, "a", "Atlas", "A", null],
		[2, "b", "Build", "B", null],
		[3, "c", "Check", "C", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await rows().nth(1).click();
	await rows().nth(2).click();
	await win.keyboard.press("Delete");
	await confirmDelete(win);
	await expect(body()).toHaveText("B");
	await win.getByRole("button", { name: "Back" }).click();
	await expect(body()).toHaveText("A");
	await win.getByRole("button", { name: "Forward" }).click();
	await expect(body()).toHaveText("B");
	await expect(win.getByRole("button", { name: "Forward" })).toBeDisabled();
	await close();
});

test("history shortcuts override caret movement only for plain Alt arrows", async (t) => {
	const { launch, profile, database, rows, body, close } = desktop(t);
	seedTree(t, profile, database, [
		[1, "a", "One", "First body", null],
		[2, "b", "Two", "Second body", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await rows().last().click();
	await body().press("Control+End");
	await win.keyboard.press("Alt+Shift+ArrowLeft");
	assert.ok(
		await win.evaluate(() => window.getSelection().toString().length > 0),
	);
	await expect(body()).toHaveText("Second body");
	await body().press("Control+End");
	await win.keyboard.press("Alt+ArrowLeft");
	await expect(body()).toHaveText("First body");
	await body().press("Control+Home");
	await win.keyboard.press("Alt+ArrowRight");
	await expect(body()).toHaveText("Second body");
	await rows().last().press("Alt+ArrowRight");
	await expect(win.getByRole("button", { name: "Collapse One" })).toBeVisible();
	await rows().last().press("Alt+ArrowLeft");
	await expect(win.getByRole("button", { name: "Collapse One" })).toHaveCount(
		0,
	);
	await expect(body()).toHaveText("Second body");
	await close();
});

test("filtering scrolled results reveals the target and distinguishes long duplicate paths", async (t) => {
	const { launch, profile, database, title, resize, close, shot } = desktop(t);
	seedTree(t, profile, database, [
		[1, "a", "Documentation for the product beta", "", null],
		[2, "b", "Daily implementation and verification milestones", "", 1],
		...Array.from({ length: 48 }, (_, i) => [
			i + 3,
			String(i),
			i % 2 ? "Todo" : "Note",
			"",
			2,
		]),
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await resize(560, 360);
	await win
		.getByRole("button", { name: "Go to anything", exact: true })
		.click();
	const matches = win.locator(".matches");
	const current = matches.locator(".highlight");
	await win.keyboard.type("No");
	await matches.hover();
	await win.mouse.wheel(0, 700);
	await expect(current).not.toBeInViewport();
	await win.keyboard.type("te");
	await expect(current).toBeInViewport({ ratio: 1 });
	const ids = matches.locator("small");
	await expect(ids.first()).toHaveText("#3");
	await expect(ids.nth(1)).toHaveText("#5");
	await expect(ids.first()).toBeInViewport({ ratio: 1 });
	await expect(ids.nth(1)).toBeInViewport({ ratio: 1 });
	await shot("duplicates");
	await win.keyboard.press("Enter");
	await expect(title()).toHaveValue("Note");
	await expect(win.locator("#page-3")).toHaveAttribute("aria-current", "page");
	await close();
});

test("reopening the sole tab keeps each intervening dashboard visit", async (t) => {
	const { launch, profile, database, rows, body, close } = desktop(t);
	seedTree(t, profile, database, [
		[1, "a", "One", "A", null],
		[2, "b", "Two", "B", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	const back = win.getByRole("button", { name: "Back" }),
		forward = win.getByRole("button", { name: "Forward" });
	await expect(body()).toHaveText("A");
	const dashboard = win.locator(".see-dashboard");
	await win.keyboard.press("Control+w");
	await expect(dashboard).toBeVisible();
	await rows().first().click();
	await expect(body()).toHaveText("A");
	// The dashboard selected on close is a real visit between the two opens.
	async function visit(direction, text) {
		await direction.click();
		if (text) await expect(body()).toHaveText(text);
		else await expect(dashboard).toBeVisible();
	}
	await visit(back);
	await visit(back, "A");
	await visit(back);
	await expect(back).toBeDisabled();
	await visit(forward, "A");
	await visit(forward);
	await visit(forward, "A");
	await expect(forward).toBeDisabled();
	await win.keyboard.press("Control+w");
	await visit(back, "A");
	await win.keyboard.press("Control+w");
	await rows().last().click();
	await visit(back);
	await visit(back, "A");
	await visit(forward);
	await visit(forward, "B");
	await visit(back);
	await visit(back, "A");
	await rows().last().press("Delete");
	await confirmDelete(win);
	await expect(rows()).toHaveCount(1);
	await expect(body()).toHaveText("A");
	await visit(forward);
	await expect(forward).toBeDisabled();
	await close();
});

test("Markdown undo and redo follow the page, including closed tabs and restored branches", async (t) => {
	const { launch, profile, database, rows, body, close, saved } = desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Project", "Parent", null],
		[2, "b", "Notes", "A", 1],
		[3, "c", "Notes", "B", null],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const tab = (i) => win.getByRole("tab").nth(i);
	const check = async (text) => expect(body()).toHaveText(text);
	async function append(text) {
		await body().press("Control+End");
		await win.keyboard.insertText(text);
	}
	await rows().nth(1).click();
	await append(" one");
	await rows().last().click();
	await append(" two");
	await tab(1).click();
	await check("A one");
	await body().press("Control+z");
	await check("A");
	await win.keyboard.press("Control+w");
	await check("B two");
	await body().press("Control+z");
	await check("B");
	await rows().nth(1).click();
	await check("A");
	await body().press("Control+Shift+Z");
	await check("A one");
	await win.keyboard.press("Alt+ArrowLeft");
	await check("B");
	await body().press("Control+Shift+Z");
	await check("B two");
	await win.keyboard.press("Alt+ArrowRight");
	await check("A one");
	await rows().first().press("Delete");
	await confirmDelete(win);
	await check("B two");
	await body().press("Control+z");
	await check("B");
	await body().press("Control+z");
	await check("B");
	await expect(rows()).toHaveText(["Notes"]);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await rows().nth(1).click();
	await check("A one");
	await body().press("Control+z");
	await check("A");
	await append(" changed");
	await check("A changed");
	await body().press("Control+Shift+Z");
	await check("A changed");
	await rows().last().click();
	await body().press("Control+Shift+Z");
	await check("B two");
	await saved();
	await close();
	assert.deepEqual(
		db
			.prepare("SELECT body FROM pages ORDER BY id")
			.all()
			.map((p) => p.body),
		["Parent", "A changed", "B two"],
	);
	win = await reopenTab(await launch(), 1);
	await check("B two");
	await body().press("Control+z");
	await check("B two");
	await rows().nth(1).click();
	await body().press("Control+z");
	await check("A changed");
	await close();
});

test("Markdown scroll, selection and cursor return with their page", async (t) => {
	const { launch, profile, database, rows, body, shot, close } = desktop(t);
	const lines = Array.from(
		{ length: 120 },
		(_, i) => `Paragraph ${i + 1}`,
	).join("\n");
	seedTree(t, profile, database, [
		[1, "a", "Notes", lines, null],
		[2, "b", "Notes", "abcdefgh", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();

	const offset = () =>
		win.locator(".cm-scroller").evaluate((node) => node.scrollTop);
	await body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	await expect.poll(offset).toBeGreaterThan(1000);
	const bottom = await offset();
	await rows().last().click();
	await body().press("Control+Home");
	await win.keyboard.press("ArrowRight");
	await win.keyboard.press("ArrowRight");
	await win.keyboard.press("Alt+ArrowLeft");
	await expect.poll(offset).toBe(bottom);
	await body().focus();
	await expect
		.poll(() => win.evaluate(() => window.getSelection().toString()))
		.toBe("Paragraph 120");
	await shot("restored-selection");
	await win.keyboard.insertText("Last line");
	await expect(body().locator(".cm-line").last()).toHaveText("Last line");
	// CodeMirror scrolls the edited caret into view on its next measure.
	await win.evaluate(() => new Promise(requestAnimationFrame));
	const postEdit = await offset();
	await win.keyboard.press("Alt+ArrowRight");
	await expect(body()).toHaveText("abcdefgh");
	await body().focus();
	await win.keyboard.insertText("!");
	await expect(body()).toHaveText("ab!cdefgh");
	await rows().first().click();
	await expect.poll(offset).toBe(postEdit);
	await win.locator(".cm-scroller").hover();
	await win.mouse.wheel(0, -800);
	await expect.poll(offset).toBeLessThan(bottom - 500);
	const middle = await offset();
	await win.keyboard.press("Control+w");
	await expect(body()).toHaveText("ab!cdefgh");
	// Revisit and leave again in the same frame, before an asynchronous
	// CodeMirror measure could finish restoring the original scroll offset.
	await win.evaluate(() => {
		document.getElementById("page-1").click();
		document.getElementById("page-2").click();
	});
	await rows().first().click();
	await expect.poll(offset).toBe(middle);
	await close();
});

test("Markdown history respects visit boundaries, failed saves and a cold start", async (t) => {
	const { launch, profile, database, rows, body, title, close, retry, saved } =
		desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "One", "start", null],
		[2, "b", "Two", "start", null],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	await body().press("Control+End");
	await win.keyboard.type("1");
	await rows().last().click();
	await rows().first().click();
	await body().focus();
	await win.keyboard.type("2");
	await expect(body()).toHaveText("start12");
	await saved();
	db.exec("BEGIN IMMEDIATE");
	await body().press("Control+z");
	await expect(body()).toHaveText("start1");
	await expect(win.getByRole("alert")).toContainText("save");
	await rows().last().click();
	await expect(body()).toHaveText("start");
	await rows().first().click();
	await body().press("Control+z");
	await expect(body()).toHaveText("start");
	await body().press("Control+y");
	await expect(body()).toHaveText("start1");
	db.exec("ROLLBACK");
	await retry();
	await saved();
	await title().fill("Two");
	await rows().last().click();
	await body().press("Control+y");
	await expect(body()).toHaveText("start");
	await rows().first().click();
	await body().press("Control+y");
	await expect(body()).toHaveText("start12");
	await body().press("Control+z");
	await expect(body()).toHaveText("start1");
	await close();
	win = await reopenTab(await launch());
	await expect(rows()).toHaveText(["Two", "Two"]);
	await expect(body()).toHaveText("start1");
	await body().press("Control+y");
	await expect(body()).toHaveText("start1");
	await body().press("Control+z");
	await expect(body()).toHaveText("start1");
	await close();
});

function account(home) {
	const bin = join(home, ".local/bin");
	mkdirSync(bin, { recursive: true });
	const exe = join(bin, "ccam");
	copyFileSync("desktop/fixture-ccam.cjs", exe);
	chmodSync(exe, 0o700);
	for (const name of ["personal", "other"]) mkdirSync(join(home, name));
	const inventory = () =>
		JSON.parse(readFileSync(join(home, "inventory.json"), "utf8"));
	const flag = (name, on = true) =>
		on ? writeFileSync(join(home, name), "") : rmSync(join(home, name));
	return { inventory, flag };
}

// Use the pinned Playwright bundle's ws server over a private Unix socket.
async function sharedDaemon(t, home) {
	const root = join(home, ".codex");
	const control = join(root, "app-server-control");
	const sessions = join(root, "sessions");
	mkdirSync(sessions, { recursive: true });
	mkdirSync(control, { recursive: true });
	const http = createServer();
	const { wsServer: Server } = createRequire(import.meta.url)(
		"playwright-core/lib/utilsBundle",
	);
	const server = new Server({ server: http });
	const threads = new Map();
	const calls = [];
	const fixture = {
		threads,
		calls,
		fault: "",
		changed(thread) {
			for (const socket of server.clients)
				socket.send(
					JSON.stringify({
						method: "thread/status/changed",
						params: { threadId: thread.id, status: thread.status },
					}),
				);
		},
	};
	server.on("connection", (socket) => {
		let observer = false,
			metadataReads = 0;
		socket.on("message", (bytes) => {
			const { id, method, params } = JSON.parse(bytes);
			if (method === "thread/read") observer = !("includeTurns" in params);
			calls.push({ method, params, observer });
			const send = (result) => socket.send(JSON.stringify({ id, result }));
			switch (method) {
				case "initialize":
					return send({ codexHome: fixture.fault === "home" ? home : root });
				case "initialized":
					return;
				case "thread/list":
					return send({ data: [...threads.values()], nextCursor: null });
				case "config/read":
					if (fixture.beforeReservation) {
						const resolve = fixture.beforeReservation;
						fixture.beforeReservation = undefined;
						return resolve(() =>
							send({ config: { developer_instructions: null } }),
						);
					}
					return send({
						config:
							fixture.fault === "config"
								? {}
								: { developer_instructions: null },
					});
				case "thread/start": {
					const threadId = crypto.randomUUID();
					const thread = {
						id: threadId,
						sessionId: threadId,
						path: join(
							sessions,
							`rollout-2026-01-02T03-04-05-${threadId}.jsonl`,
						),
						preview: "",
						turns: [],
						ephemeral: false,
						cwd: params.cwd,
						status: { type: "idle" },
					};
					threads.set(threadId, thread);
					if (fixture.holdStart)
						return fixture.holdStart(() => socket.terminate());
					if (fixture.fault === "lost") return socket.terminate();
					if (fixture.fault === "stall") return;
					socket.send(
						JSON.stringify({ method: "thread/started", params: { thread } }),
					);
					return send({ thread });
				}
				case "thread/name/set":
					threads.get(params.threadId).name = params.name;
					if (fixture.fault === "lost-name") return socket.terminate();
					return send({});
				case "thread/goal/get":
					return send({ goal: threads.get(params.threadId)?.goal ?? null });
				case "thread/goal/set": {
					const thread = threads.get(params.threadId);
					assert.equal(params.origin, "user");
					assert.equal(params.status, "active");
					thread.goal = { ...thread.goal, status: "active" };
					fixture.changed(thread);
					return send({ goal: thread.goal });
				}
				case "thread/turns/list": {
					if (params.limit === 1) {
						assert.ok(["summary", "notLoaded"].includes(params.itemsView));
						assert.equal(params.sortDirection, "desc");
					}
					const thread = threads.get(params.threadId);
					const offset = Number(params.cursor ?? 0);
					const turns = thread.turns.toReversed();
					const data = turns.slice(offset, offset + params.limit).map((t) => {
						const { items, ...header } = t;
						return params.itemsView === "notLoaded" ? header : t;
					});
					const next = offset + data.length;
					const result = {
						data,
						nextCursor: next < turns.length ? String(next) : null,
					};
					if (
						params.limit !== 1 &&
						params.itemsView === "notLoaded" &&
						fixture.hold === thread.id
					) {
						const previous = fixture.release;
						fixture.release = () => {
							previous?.();
							send(result);
						};
						return;
					}
					return send(result);
				}
				case "thread/items/read":
				case "thread/items/list": {
					if (params.itemIds && !params.deferOutput) {
						fixture.details.push(() => send({ data: [] }));
						return;
					}
					fixture.beforeItems?.(params);
					const items = threads
						.get(params.threadId)
						.turns.filter((t) => !params.turnId || t.id === params.turnId)
						.flatMap((t) =>
							t.items.map((item, i) => ({
								turnId: t.id,
								item: { id: String(i), ...item },
							})),
						);
					if (params.itemIds)
						return send({
							data: items.filter((entry) =>
								params.itemIds.includes(entry.item.id),
							),
						});
					if (params.sortDirection === "desc") items.reverse();
					const start =
							params.cursor?.type === "item"
								? items.findIndex((v) => v.item.id === params.cursor.itemId) + 1
								: Number(params.cursor ?? 0),
						end = start + params.limit;
					const reply = () =>
						send({
							data: items.slice(start, end),
							nextCursor: end < items.length ? String(end) : null,
						});
					if (!params.turnId && fixture.holdProof) return;
					return reply();
				}
				case "thread/resume":
					if (fixture.refuseFirst && params.developerInstructions)
						return socket.send(
							JSON.stringify({
								id,
								error: { code: -32600, message: "Cannot resume" },
							}),
						);
					if (fixture.stallResume) {
						socket.once("close", () => {
							fixture.left = true;
						});
						return;
					}
					return send({ thread: threads.get(params.threadId) });

				case "thread/queue/list":
					return send({ data: fixture.queue ?? [], nextCursor: null });
				case "thread/queue/delete": {
					const queue = fixture.queue;
					fixture.queue = queue.filter(
						(entry) => entry.id !== params.queuedSubmissionId,
					);
					if (fixture.loseDelete) return socket.terminate();
					return send({ deleted: fixture.queue.length !== queue.length });
				}
				case "turn/steer":
					return fixture.steer(
						params,
						send,
						() =>
							socket.send(
								JSON.stringify({
									id,
									error: { code: -32600, message: "no active turn to steer" },
								}),
							),
						() => socket.terminate(),
					);
				case "turn/start":
					return fixture.start(params, send);
				case "thread/queue/add":
					return fixture.add(params, send, () => socket.terminate());
				case "thread/read": {
					const thread = { ...threads.get(params.threadId) };
					if (observer && fixture.holdSee) {
						fixture.releaseSee = () => send({ thread });
						return;
					}
					if (
						!observer &&
						!params.includeTurns &&
						++metadataReads === 2 &&
						fixture.holdStatus
					) {
						fixture.status = () => send({ thread });
						socket.once("close", () => {
							fixture.left = true;
						});
						return;
					}
					if (
						!observer &&
						!params.includeTurns &&
						fixture.onMetadata?.(thread, send)
					)
						return;
					if (params.includeTurns) {
						if (fixture.hold === thread.id) {
							fixture.release = () => send({ thread });
							return;
						}
						if (fixture.fault === "stall-history") return;
						if (fixture.fault !== "missing")
							writeFileSync(thread.path, JSON.stringify({ id: thread.id }));
					}
					if (fixture.fault === "id")
						thread.id = thread.sessionId = crypto.randomUUID();
					return send({ thread });
				}
				default:
					assert.fail(method);
			}
		});
	});
	http.listen(join(control, "app-server-control.sock"));
	await once(http, "listening");
	t.after(() => {
		for (const client of server.clients) client.terminate();
		server.close();
		http.close();
	});
	return fixture;
}

test("only a missing Codex listener authorizes picker startup", async (t) => {
	const { home, launch, create, shot } = desktop(t);
	const root = join(home, ".codex");
	const control = join(root, "app-server-control");
	const socket = join(control, "app-server-control.sock");
	const bin = join(home, ".local/bin");
	const starts = join(home, "starts");
	mkdirSync(control, { recursive: true });
	symlinkSync(join(home, "gone"), socket);
	const win = await launch();
	await create();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	const retry = () => click("Try again");
	await click("Link existing Codex");
	await expect(win.getByText(/Cannot run Codex/)).toBeVisible();
	assert.equal(existsSync(bin), false);
	await shot("missing-daemon");
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "codex"),
		'#!/bin/sh\necho "$@" >> "$HOME/starts"\necho private-error >&2\nexit 1\n',
		{ mode: 0o700 },
	);
	const managed = join(root, "app-server-daemon");
	mkdirSync(managed);
	const record = join(managed, "daemon.pid");
	const bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
	const startTicks = Number(
		readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[19],
	);
	const publish = (boot) =>
		writeFileSync(
			record,
			JSON.stringify({
				pid: process.pid,
				processIdentity: { bootId: boot, startTicks },
			}),
		);
	publish(bootId);
	await retry();
	await expect(win.getByText(/may still be running/)).toBeVisible({
		timeout: 7000,
	});
	rmSync(socket);
	writeFileSync(socket, "occupied");
	await retry();
	await expect(win.getByText(/Cannot reach the shared/)).toBeVisible();
	assert.equal(readFileSync(socket, "utf8"), "occupied");
	assert.equal(existsSync(starts), false);
	rmSync(socket);
	symlinkSync(join(home, "gone"), socket);
	publish(crypto.randomUUID());
	await retry();
	await expect(win.getByText(/systemd user manager/)).toBeVisible();
	await expect(win.getByText(/private-error/)).toHaveCount(0);
	await shot("missing-user-manager");
	assert.equal(existsSync(starts), false);

	// An incomplete PID record only allows waiting for the listener.
	writeFileSync(record, "");
	await retry();
	await expect(win.getByText(/may still be running/)).toBeVisible({
		timeout: 7000,
	});
	rmSync(socket);
	await retry();
	await expect(win.getByText(/Loading conversations/)).toBeVisible();
	const daemon = await sharedDaemon(t, home);
	await expect(win.getByText(/No saved Codex/)).toBeVisible();
	await win.keyboard.press("Escape");
	daemon.fault = "home";
	await click("Link existing Codex");
	await expect(win.getByText(/Could not verify the shared/)).toBeVisible();
	daemon.fault = "";
	await retry();
	await expect(win.getByText(/No saved Codex/)).toBeVisible();
	assert.equal(existsSync(starts), false);
});

test("interrupt veto keeps a rejected draft editable until retry and normal close", async (t) => {
	const { launch, create, title, interrupt, database, retry, saved, close } =
		desktop(t);
	const win = await launch();
	await create();
	await expect(title()).toBeVisible();
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	db.exec("BEGIN IMMEDIATE");
	await title().fill("Before interrupt");
	interrupt();
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	db.exec("ROLLBACK");
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(title()).toHaveValue("Before interrupt");
	assert.equal(db.prepare("SELECT count(*) AS n FROM frame").get().n, 0);
	db.exec("DROP TRIGGER reject_save");
	await title().fill("Recovered");
	await retry();
	await saved();
	await close();
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Recovered");
	assert.ok(db.prepare("SELECT layout FROM frame").get());
});

function assignmentTurn(clientId, text) {
	return {
		id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
		completedAt: 15,
		status: "completed",
		items: [
			{ type: "userMessage", clientId, content: [{ type: "text", text }] },
		],
	};
}

function receiptGate(home) {
	const gate = join(home, "cut");
	const fixture = join(home, "cut.so");
	execFileSync("cc", [
		"-shared",
		"-fPIC",
		"desktop/cut-receipt.c",
		"-o",
		fixture,
	]);
	return { LD_PRELOAD: fixture, CUT_RECEIPT: gate };
}

async function stopped(pid, timeout) {
	await expect
		.poll(() => readFileSync(`/proc/${pid}/status`, "utf8"), {
			timeout,
			intervals: [10, 20, 40],
		})
		.toMatch(/State:\s+T/);
}

for (const { scenario, recovery, send, stalled } of [
	{ scenario: "during layout save" },
	{ scenario: "after save veto and retry", recovery: true },
	{ scenario: "with an edit and send", send: true },
	{ scenario: "with a stalled sender", send: true, stalled: true },
]) {
	test(`terminal Ctrl+C drains delayed storage ${scenario}`, async (t) => {
		const home = mkdtempSync(join(tmpdir(), "rig-tty-"));
		const profile = join(home, "profile");
		// mise terminates its task on a second Ctrl+C. Exercise recovery
		// with the same desktop command directly in the controlling terminal.
		const launch = recovery
			? "node_modules/electron/dist/electron desktop/dev.cjs"
			: "mise run --skip-tools --skip-deps desktop --";
		const terminal = spawn(
			"script",
			[
				"-qefc",
				`exec ${launch} --ozone-platform=headless --disable-gpu --remote-debugging-port=0`,
				"/dev/null",
			],
			{
				env: {
					HOME: home,
					PATH: process.env.PATH,
					SHELL: "/bin/sh",
					MISE_CEILING_PATHS: resolve(".."),
					MISE_TRUSTED_CONFIG_PATHS: process.cwd(),
					MISE_OFFLINE: "true",
					RIG_PROFILE_DIR: profile,
				},
			},
		);
		const exited = once(terminal, "close");
		let output = "";
		for (const stream of [terminal.stdout, terminal.stderr])
			stream.on("data", (chunk) => {
				output += chunk;
			});
		let storage, electron, db;
		t.after(async () => {
			db?.close();
			for (const pid of [storage, electron]) {
				if (pid && existsSync(`/proc/${pid}`)) process.kill(pid, "SIGKILL");
			}
			terminal.kill();
			await exited;
			rmSync(home, { recursive: true, force: true });
		});
		const endpoint = () =>
			output.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1];
		await expect.poll(endpoint).toBeTruthy();
		const browser = await chromium.connectOverCDP(endpoint(), {
			timeout: 5000,
		});
		const session = await browser.newBrowserCDPSession();
		const { processInfo } = await session.send("SystemInfo.getProcessInfo");
		electron = processInfo.find((p) => p.type === "browser").id;
		const context = browser.contexts()[0];
		const win =
			context.pages()[0] ??
			(await context.waitForEvent("page", { timeout: 5000 }));
		win.setDefaultTimeout(5000);
		await win.getByRole("button", { name: "New node" }).first().click();
		const title = win.getByRole("textbox", { name: "Node title" });
		await expect(title).toBeEditable();
		db = fixtureDatabase(join(profile, "pages.sqlite"));
		storage = childOf(electron);
		assert.ok(storage);
		assert.equal(
			readFileSync(`/proc/${storage}/cmdline`, "utf8").split("\0")[3],
			profile,
		);
		async function interrupt() {
			terminal.stdin.write("\x03");
			await expect(win.getByRole("navigation")).toHaveAttribute(
				"aria-busy",
				"true",
			);
		}
		if (recovery) {
			db.exec(
				"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
			);
			db.exec("BEGIN IMMEDIATE");
			await title.fill("Rejected");
			await interrupt();
			db.exec("ROLLBACK");
			await expect(win.getByRole("alert")).toContainText("save");
			await expect(title).toHaveValue("Rejected");
			await expect(title).toBeEditable();
			assert.equal(db.prepare("SELECT count(*) AS n FROM frame").get().n, 0);
			db.exec("DROP TRIGGER reject_save");
			await win.getByRole("button", { name: "Retry", exact: true }).click();
			await expect(win.getByRole("status")).toHaveText("Saved");
			assert.equal(
				db.prepare("SELECT title FROM pages").get().title,
				"Rejected",
			);
		}
		let finish;
		const adds = [];
		if (send) {
			await win.setViewportSize({ width: 1120, height: 760 });
			const daemon = await sharedDaemon(t, home);
			daemon.add = (params, reply) => {
				adds.push(params);
				finish = () =>
					reply({ queuedSubmission: { ...params, id: "accepted" } });
			};
			const button = (name) => win.getByRole("button", { name, exact: true });
			await seedChat(win, "codex");
			await win
				.getByRole("group", { name: "Codex #1", exact: true })
				.locator(".session-open")
				.click();
			await expect(win.getByText("No messages yet")).toBeVisible();
			await win.getByRole("textbox", { name: "Message" }).fill("Check this");
			await button("When it has time").click();
			await button("Send").click();
			await expect.poll(() => !!finish).toBe(true);
			await expect(win.locator(".outgoing")).toContainText("Sending");
			const { rig, session } = db
				.prepare("SELECT rig,session FROM conversations")
				.get();
			assert.equal(adds[0].threadId, session);
			assert.deepEqual(adds[0].input, [{ type: "text", text: "Check this" }]);
			assert.equal(
				db.prepare("SELECT client FROM attempt WHERE rig=?").get(rig).client,
				adds[0].clientUserMessageId,
			);
		}
		if (recovery) db.exec("BEGIN IMMEDIATE");
		else process.kill(storage, "SIGSTOP");
		if (send || recovery) await title.fill("Before interrupt");
		// Hold the write until the renderer has entered the close handshake.
		await interrupt();

		if (recovery) db.exec("ROLLBACK");
		else process.kill(storage, "SIGCONT");
		if (send && !stalled) finish();
		// mise reports a terminal interrupt as 130.
		await expect
			.poll(() => terminal.exitCode, {
				timeout: stalled && send ? 20000 : 6000,
			})
			.toBe(recovery ? 0 : 130);
		await exited;
		// Inspect the durable result even when the window and Core exited together.
		if (send) assert.equal(adds.length, 1);
		assert.doesNotMatch(output, /Page storage stopped/);
		for (const pid of [electron, storage])
			await expect.poll(() => existsSync(`/proc/${pid}`)).toBe(false);
		const page = db.prepare("SELECT id, title FROM pages").get();
		if (send || recovery) assert.equal(page.title, "Before interrupt");
		assert.deepEqual(savedTabs(db), {
			tabs: [page.id],
			selected: page.id,
			collapsed: [],
		});
	});
}

test("close drains an edit behind a failed background read", async (t) => {
	const { launch, create, database, pid, title, close, saved } = desktop(t);
	const win = await launch();
	await create();
	await saved();
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec("BEGIN EXCLUSIVE");
	const poll = win.evaluate(() => window.pages.snapshot());
	await waitingForLock(pid());
	await title().fill("Still saving");
	const closing = close();
	assert.equal(await poll, undefined);
	db.exec("ROLLBACK");
	await closing;
	assert.equal(
		db.prepare("SELECT title FROM pages").get().title,
		"Still saving",
	);
});

// Existing sessions for tests of reading, attachments and drafts. Use the
// same bridge as All without injecting an initial turn into fixture history.
async function seedChat(win, provider = "codex", inspect = () => {}) {
	const page = Number(
		(await win.locator(".node-path .copy-number").first().textContent()).slice(
			1,
		),
	);
	const plan = await win.evaluate(
		(request) => window.pages.conversation(request),
		{ page, action: "preview", provider },
	);
	assert.ok(plan.key, plan.message);
	inspect(plan);
	const result = await win.evaluate(
		(request) => window.pages.conversation(request),
		{ page, action: "start", key: plan.key, acknowledged: [] },
	);
	return { ...result, cwd: plan.cwd };
}

async function writeOnNode(win, words) {
	const field = win.locator(".node-start textarea");
	await field.fill(words);
	await field.press("Enter");
}

async function rowAction(win, index, name = "Check") {
	const menu =
		typeof index === "number"
			? win.locator(".here .session-more").nth(index)
			: win
					.locator(".here")
					.getByRole("group", { name: index, exact: true })
					.locator(".session-more");
	await menu.click();
	await win
		.getByRole("dialog")
		.getByRole("button", { name, exact: true })
		.click();
}

test("conversation rows keep names, activity and actions distinct at minimum width", async (t) => {
	const { home, database, launch, create, title, resize, shot, close } =
		desktop(t);
	account(home);
	const daemon = await sharedDaemon(t, home);
	const win = await launch();
	await create();
	await title().fill("Authentication");
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	for (let i = 1; i <= 4; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	await seedChat(win, "claude");
	await win.locator(".more-here").click();
	await expect(
		win
			.getByRole("group", { name: "Claude #5", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	const threads = [...daemon.threads.values()];
	threads[0].status.type = "active";
	threads[2].status.type = "notLoaded";
	const name = `Review-${"W".repeat(84)}final`;
	const folder = join(
		home,
		"projects",
		"authentication",
		"token-refresh",
		"integration-tests",
	);
	mkdirSync(folder, { recursive: true });
	threads[2].cwd = folder;
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec(`
		BEGIN IMMEDIATE;
		CREATE TABLE IF NOT EXISTS conversation_names(rig TEXT PRIMARY KEY, name TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS codex_imports(rig TEXT PRIMARY KEY);
		INSERT INTO codex_imports SELECT rig FROM conversations WHERE number=3;
		INSERT INTO conversation_names SELECT rig,'Session tests' FROM conversations WHERE number IN (1,2);
	`);
	db.prepare("UPDATE conversations SET cwd=? WHERE number=3").run(folder);
	db.prepare(
		"INSERT INTO conversation_names SELECT rig,? FROM conversations WHERE number=3",
	).run(name);
	db.exec("COMMIT");
	await rowAction(win, 0);
	await click("Refresh list");
	const rows = win.locator(".session");
	const open = win.getByRole("button", { name: /Codex #3.*Linked/ });
	const more = (row) =>
		row.getByRole("button", { name: "Conversation actions" });
	await expect(rows.locator(".activity")).toHaveText(
		Array(4).fill("Not checked"),
	);
	await expect(
		rows.last().getByRole("button", { name: /Herdr Claude #5 personal/ }),
	).toHaveAttribute("title", /restart Claude/);
	await expect(rows).toHaveCount(5);
	await expect(win.locator(".here")).not.toContainText(folder);
	await expect(win.locator(".here")).not.toContainText("Herdr ↗");
	await shot("workers");
	await resize(560, 360);
	const second = more(rows.nth(1));
	await second.focus();
	await win.keyboard.press("Tab");
	await expect(open).toBeFocused();
	await expect(open.locator("bdi")).toHaveText(name);
	const hint = rows.nth(2).locator(".session-hint");
	assert.equal(
		await hint.evaluate((el) => getComputedStyle(el, "::before").content),
		JSON.stringify(name),
	);
	await expect(hint).toBeInViewport({ ratio: 1 });
	assert.ok(await hint.evaluate((el) => el.scrollHeight <= el.clientHeight));
	await shot("workers-focus");
	await expect(open).toBeInViewport({ ratio: 1 });
	await expect(open).toHaveAccessibleName(new RegExp(name));
	const focusedBounds = await open.boundingBox();
	for (const action of ["Pin", "Hold"]) {
		await win.keyboard.press("Tab");
		await expect(
			rows
				.nth(2)
				.getByRole("button", { name: `${action} ${name}`, exact: true }),
		).toBeFocused();
	}
	await win.keyboard.press("Tab");
	await expect(more(rows.nth(2))).toBeFocused();
	await expect(more(rows.nth(2))).toHaveCSS("opacity", "1");
	await expect(hint).toBeHidden();
	assert.deepEqual(await open.boundingBox(), focusedBounds);
	await expect(rows.nth(2)).toBeInViewport({ ratio: 1 });
	await shot("workers-narrow");
	const assertFits = async () => {
		for (const el of await rows.locator("button, .activity").all())
			assert.ok(
				await el.evaluate((node) => node.scrollWidth <= node.clientWidth),
			);
		const meta = await open.locator(".here-detail").boundingBox();
		const status = await open.locator(".activity").boundingBox();
		assert.ok(meta.x + meta.width <= status.x);
	};
	await assertFits();
	for (let i = 0; i < 3; i++) await win.keyboard.press("Shift+Tab");
	await expect(open).toBeFocused();
	const reads = () =>
		daemon.calls
			.filter((c) => !c.observer && c.method === "thread/read")
			.map((c) => c.params.threadId);
	const before = reads().length;
	// The name covers Go to anything at minimum size. Clicking it must not
	// reach the toolbar underneath or activate the conversation.
	const bounds = await hint.boundingBox();
	await hint.click({ position: { x: bounds.width - 60, y: 10 } });
	await expect(win.locator("dialog[open]")).toHaveCount(0);
	await second.focus();
	await win.keyboard.press("Tab");
	await expect(open).toBeFocused();
	await more(rows.nth(2)).click();
	await expect(win.locator(".conversation-actions .folder-path")).toHaveText(
		folder,
	);
	await click("Check");
	await expect(win.getByText(/#3 · Codex thread found/)).toBeVisible();
	assert.deepEqual(reads().slice(before), [threads[2].id]);
	daemon.fault = "id";
	await expect(rows.locator(".activity")).toHaveText(
		Array(4).fill("Not checked"),
	);
	await assertFits();
	await second.focus();
	await win.keyboard.press("Tab");
	await expect(open).toBeFocused();
	await rowAction(win, 2, "Open in Herdr ↗");
	await expect(win.getByText(/#3 · Session unavailable/)).toBeVisible();
	await second.press("Enter");
	await click("Check");
	await expect(win.getByText(/#2 · Session unavailable/)).toBeVisible();
	await click("Refresh list");
	await rowAction(win, 1, "Open in Herdr ↗");
	await expect(win.getByText(/#2 · Session unavailable/)).toBeVisible();
	assert.deepEqual(reads().slice(before), [
		threads[2].id,
		threads[2].id,
		threads[1].id,
		threads[1].id,
	]);
	await close();
});

async function plannedFolder(win, profile) {
	const path = await win.locator(".folder-path").textContent();
	assert.equal(dirname(path), join(profile, "conversations"));
	assert.match(path, /\/[a-f0-9-]{36}$/);
	assert.ok(!existsSync(path));
	return path;
}

async function inspectPendingLaunch(win) {
	const board = win.locator(".see-dashboard");
	const check = board.getByRole("button", {
		name: "Check in All conversations",
	});
	await expect(check).toBeVisible();
	await expect(board).not.toContainText(
		/No conversations yet|Nothing needs you/,
	);
	await check.click();
	await expect(
		win.locator(".session").filter({ hasText: "Uncertain" }),
	).toHaveCount(1);
}

test("after a restart the pilot can continue exactly the paused goal from the dashboard", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const db = seedTree(t, d.profile, d.database, []);
	await stopTrial(d.profile, "SIGKILL");
	const rig = crypto.randomUUID(),
		id = crypto.randomUUID(),
		turn = "01951395-4217-7000-8000-0123456789ab";
	const root = join(d.home, ".codex");
	const cwd = join(d.profile, "conversations", rig);
	mkdirSync(cwd, { recursive: true });
	const path = join(
		root,
		"sessions",
		`rollout-2026-01-02T03-04-05-${id}.jsonl`,
	);
	writeFileSync(path, "{}");
	const goal = {
		status: "paused",
		objective: "Check the editor on a small screen",
		updatedAt: 3,
	};
	daemon.threads.set(id, {
		id,
		sessionId: id,
		path,
		ephemeral: false,
		cwd,
		goal,
		status: { type: "idle" },
		turns: [
			{
				id: turn,
				startedAt: 2,
				completedAt: Math.floor(Date.now() / 1000),
				status: "completed",
				items: [],
			},
		],
	});
	db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,?,'codex',?,?,'Local')",
	).run(rig, `conversations/${rig}`, root, id);
	db.prepare("INSERT INTO see(rig,turn,phase) VALUES(?,?,?)").run(
		rig,
		turn,
		JSON.stringify({ Running: null }),
	);
	db.prepare("INSERT INTO team_pause(caller,goal) VALUES(1,?)").run(
		JSON.stringify(goal),
	);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	const button = win.getByRole("button", { name: "Continue goal" });
	await expect(button).toBeInViewport({ ratio: 1 });
	await expect(win.getByText("Goal paused", { exact: true })).toBeVisible();
	await expect(win.getByText(goal.objective)).toBeVisible();
	await d.shot("continue-goal");
	await d.resize(560, 360);
	await button.scrollIntoViewIfNeeded();
	await expect(button).toBeInViewport({ ratio: 1 });
	await d.shot("continue-small");
	const setters = () =>
		daemon.calls.filter((c) => c.method === "thread/goal/set");
	assert.equal(setters().length, 0);
	await button.click();
	await expect(button).toHaveCount(0);
	assert.deepEqual(
		setters().map((c) => c.params.threadId),
		[id],
	);
	await d.close();
});

test("Pause wakes and Resume wakes survive a Core and window restart", async (t) => {
	const d = desktop(t);
	let win = await d.launch();
	const control = (name) => win.getByRole("button", { name, exact: true });
	const paused = () => win.getByText("Automatic wakes paused", { exact: true });
	await control("Pause wakes").click();
	await expect(paused()).toBeVisible();
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	win = await d.launch(d.profile, undefined, [560, 360]);
	await expect(paused()).toBeInViewport({ ratio: 1 });
	await expect(control("Resume wakes")).toBeInViewport({ ratio: 1 });
	await d.shot("paused-wakes");
	await control("Resume wakes").click();
	await expect(control("Pause wakes")).toBeVisible();
	await expect(paused()).toHaveCount(0);
	await d.close();
	await stopTrial(d.profile);
	win = await d.launch();
	await expect(control("Pause wakes")).toBeVisible();
	await d.close();
});

test("a lost first launch is visible on the dashboard after restart", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	await d.create();
	daemon.fault = "lost";
	const first = "Review the design and check the final crossing on Friday.";
	await writeOnNode(win, first);
	await expect(win.getByText(/Codex launch uncertain/)).toBeVisible();
	await d.close();
	const reopened = await d.launch();
	await inspectPendingLaunch(reopened);
	await reopened.locator(".unsent-first summary").click();
	await expect(reopened.locator(".unsent-first p")).toHaveText(first);
	assert.equal(daemon.threads.size, 1);
	await d.close();
});

test("Codex and Claude stay distinct through page changes, lost receipts and restart", {
	timeout: 40000,
}, async (t) => {
	const {
		home,
		profile,
		database,
		launch,
		close,
		create,
		title,
		body,
		resize,
		shot,
	} = desktop(t);
	const { inventory } = account(home);
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await create();
	await title().fill("Authentication");
	await writeOnNode(win, "Check the draft");
	await expect(win.locator(".node-start [role=status]")).toContainText(/Codex/);
	await expect(win.locator(".node-start textarea")).toHaveValue(
		"Check the draft",
	);
	const daemon = await sharedDaemon(t, home);
	await win.locator("#page-1").hover();
	await click("Add child to Authentication");
	await title().fill("Rendering shaders");
	await body().fill("Private body marker");
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	const rows = () =>
		db
			.prepare(
				"SELECT rig,provider,session,cwd,node AS page FROM conversations JOIN links USING(rig) ORDER BY number",
			)
			.all();
	daemon.fault = "home";
	await writeOnNode(win, "Check the draft");
	await expect(win.locator(".node-start [role=status]")).toContainText(
		/Codex|started/,
	);
	assert.deepEqual(rows(), []);
	daemon.fault = "config";
	await writeOnNode(win, "Check the draft");
	await expect(win.locator(".node-start [role=status]")).toContainText(
		/Check the Rig executable/,
	);
	assert.deepEqual(rows(), []);
	assert.equal(
		daemon.calls.some((c) => c.method === "thread/start"),
		false,
	);
	daemon.fault = "";
	for (const [index, provider] of [
		"Claude",
		"Codex",
		"Claude",
		"Codex",
	].entries()) {
		await seedChat(win, provider.toLowerCase());
		await expect(
			win
				.getByRole("group", { name: `${provider} #${index + 1}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const original = rows();
	assert.deepEqual(
		original.map((r) => r.session),
		[
			inventory()[0].sessionId,
			[...daemon.threads.keys()][0],
			inventory()[1].sessionId,
			[...daemon.threads.keys()][1],
		],
	);
	for (const row of original) {
		assert.equal(row.page, 2);
		assert.equal(row.cwd, `conversations/${row.rig}`);
		assert.notEqual(row.rig, row.session);
	}
	await shot("codex-list");
	await resize(560, 360);
	await shot("codex-narrow");
	await resize(1120, 760);
	await title().fill("Renderer");
	await win.locator("#page-2").press("Alt+ArrowLeft");
	await expect(win.locator("nav > ul > li > .row > #page-2")).toBeVisible();
	daemon.fault = "lost";
	await writeOnNode(win, "Try a new task");
	await expect(win.getByText(/Codex launch uncertain/)).toBeVisible();
	await close();
	win = await launch();
	await inspectPendingLaunch(win);
	await win.getByRole("tab").nth(1).click();
	await expect(title()).toHaveValue("Renderer");
	await expect(body()).toHaveText("Private body marker");
	assert.deepEqual(rows().slice(0, 4), original);
	assert.equal(rows()[4].session, null);
	await expect(win.getByRole("button", { name: /Codex #5/ })).toBeDisabled();
	const check = async (identity) => {
		const more = win.locator(".more-here").filter({ hasText: /\d+ more/ });
		if (await more.isVisible()) await more.click();
		await rowAction(win, identity);
	};
	await check("Codex #5");
	await expect(win.getByText(/still uncertain/)).toBeVisible();
	await writeOnNode(win, "Check this too");
	await expect(win.locator(".node-start button")).toHaveText("Start another");
	assert.equal(daemon.threads.size, 3);
	daemon.fault = "id";
	await check("Codex #2");
	await expect(win.getByText(/Session unavailable/)).toBeVisible();
	daemon.fault = "";
	await check("Codex #4");
	await expect(win.getByText(/Codex thread found/)).toBeVisible();
	assert.equal(
		daemon.calls.findLast((call) => !call.observer).params.threadId,
		original[3].session,
	);
	await win.locator("#page-1").click();
	await expect(win.locator(".session")).toHaveCount(0);
	await win.locator("#page-2").click();
	daemon.fault = "stall";
	await writeOnNode(win, "Start a different task");
	await click("Start another");
	await expect(win.getByText(/Codex launch uncertain/)).toBeVisible({
		timeout: 8000,
	});
	await check("Claude #1");
	await expect(win.getByText(/Live session found/)).toBeVisible();
	assert.equal(daemon.threads.size, 4);
	daemon.fault = "lost-name";
	await writeOnNode(win, "One further task");
	await click("Start another");
	await expect(win.getByText(/Codex launch uncertain/)).toBeVisible();
	await close();
	win = await reopenTab(await launch(), 1);
	assert.equal(rows()[6].session, null);
	assert.equal(
		[...daemon.threads.values()].at(-1).name,
		`rig-${rows()[6].rig}`,
	);
	await check("Codex #7");
	await expect(win.getByText(/still uncertain/)).toBeVisible();
	assert.equal(daemon.threads.size, 5);
	assert.doesNotMatch(
		JSON.stringify(daemon.calls),
		/Private body marker|Rendering shaders|Renderer/,
	);
	const folders = rows()
		.filter((row) => row.provider === "codex")
		.map((row) => join(profile, row.cwd));
	for (const [i, call] of daemon.calls
		.filter((c) => c.method === "thread/start")
		.entries()) {
		const { developerInstructions } = call.params;
		assert.match(developerInstructions, /rig.* whoami/);
		assert.deepEqual(call.params, { cwd: folders[i], developerInstructions });
	}
	await close();
});

test("Codex keeps the confirmed ID when history stalls and blocks missing rollouts before Herdr", async (t) => {
	const { home, database, launch, create, close, shot } = desktop(t);
	account(home);
	const marker = join(home, "herdr-called");
	writeFileSync(
		join(home, ".local/bin/herdr-app"),
		'#!/bin/sh\necho called > "$HOME/herdr-called"\n',
		{ mode: 0o700 },
	);
	const daemon = await sharedDaemon(t, home);
	daemon.fault = "stall-history";
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await create();
	const receipt = await seedChat(win);
	assert.match(receipt.message, /Codex ID saved/);
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	const rows = () =>
		db.prepare("SELECT rig,session,nonce,pin FROM conversations").all();
	const original = rows();
	const [thread] = daemon.threads.values();
	assert.equal(original[0].session, thread.id);
	assert.equal(original[0].nonce, null);
	assert.equal(original[0].pin, null);
	await close();
	win = await reopenTab(await launch());
	const historyReads = () =>
		daemon.calls.filter((c) => c.params?.includeTurns).length;
	const blocked = async () => {
		if (await win.getByRole("button", { name: "Refresh list" }).count())
			await click("Refresh list");
		await rowAction(win, 0, "Open in Herdr ↗");
		await expect(win.getByText(/Codex history unavailable/)).toBeVisible();
		assert.deepEqual(rows(), original);
		assert.equal(existsSync(marker), false);
	};
	daemon.fault = "missing";
	await blocked();
	await shot("codex-history");
	assert.equal(historyReads(), 2);
	daemon.fault = "";
	await rowAction(win, 0);
	await expect(win.getByText(/Codex thread found/)).toBeVisible();
	assert.equal(historyReads(), 3);
	const path = thread.path;
	thread.path = join(home, `rollout-2026-01-02T03-04-05-${thread.id}.jsonl`);
	writeFileSync(thread.path, "outside");
	await blocked();
	thread.path = path;
	const held = join(home, "held");
	renameSync(path, held);
	thread.preview = "Prior message";
	await blocked();
	thread.preview = "";
	thread.status.type = "notLoaded";
	await blocked();
	renameSync(held, path);
	await rowAction(win, 0);
	await expect(win.getByText(/Codex thread found/)).toBeVisible();
	assert.equal(historyReads(), 3);
	assert.equal(daemon.threads.size, 1);
	assert.deepEqual(rows(), original);
	await close();
});

test("Claude launches stay on their page and uncertain replies never relaunch", {
	timeout: 40000,
}, async (t) => {
	const {
		home,
		launch,
		profile,
		create,
		title,
		shot,
		resize,
		close,
		database,
	} = desktop(t);
	const { inventory, flag } = account(home);
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await create();
	await title().fill("Authentication");
	const folder = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win
			.getByRole("group", { name: "Claude #1", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	await win.locator("#page-1").hover();
	await click("Add child to Authentication");
	await title().fill("Authentication");
	const child = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win
			.getByRole("group", { name: "Claude #2", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	flag("lost");
	flag("hidden");
	const third = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win.getByRole("button", { name: /Claude .*Uncertain/ }),
	).toBeDisabled();
	await shot("claude-uncertain");
	await writeOnNode(win, "Check before launching");
	await expect(win.locator(".node-start button")).toHaveText("Start another");
	assert.deepEqual(
		inventory().map((r) => r.cwd),
		[folder, child, third],
	);
	writeFileSync(join(child, "draft"), "safe");
	await title().fill("Security review");
	await win.locator("#page-2").press("Alt+ArrowLeft");
	await expect(win.locator("nav > ul > li > .row > #page-2")).toBeVisible();
	await close();
	flag("hidden", false);
	flag("lost", false);
	win = await reopenTab(await launch(), 1);
	await expect(title()).toHaveValue("Security review");
	const jobs = inventory();
	const last = jobs.at(-1);
	for (const conflicting of [
		[...jobs, { ...last, sessionId: crypto.randomUUID() }],
		[...jobs.slice(0, -1), { ...last, cwd: home }],
	]) {
		writeFileSync(join(home, "inventory.json"), JSON.stringify(conflicting));
		await rowAction(win, -1);
		await expect(win.getByText(/Launch still uncertain/)).toBeVisible();
		await expect(
			win.getByRole("button", { name: /Claude .*Uncertain/ }),
		).toBeDisabled();
		assert.deepEqual(inventory(), conflicting);
		await click("Refresh list");
		await expect(win.getByText(/Launch still uncertain/)).toHaveCount(0);
	}
	writeFileSync(join(home, "inventory.json"), JSON.stringify(jobs));
	await rowAction(win, -1);
	await expect(win.getByText(/Live session found/)).toBeVisible();
	await click("Refresh list");
	await shot("claude-list");
	await resize(560, 360);
	await shot("claude-narrow");
	flag("remap");
	await win
		.getByRole("group", { name: "Claude #2", exact: true })
		.locator(".session-open")
		.click();
	await expect(win.getByText(/Session unavailable/)).toBeVisible();
	flag("remap", false);
	await win
		.getByRole("group", { name: "Claude #2", exact: true })
		.locator(".session-open")
		.click();
	await expect(win.getByText(/Herdr App unavailable/)).toBeVisible();
	const fourth = (
		await seedChat(win, "claude", (p) =>
			assert.equal(dirname(p.cwd), join(profile, "conversations")),
		)
	).cwd;
	await expect(
		win
			.getByRole("group", { name: "Claude #4", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	assert.equal(inventory()[3].cwd, fourth);
	await win.locator("#page-2").press("Delete");
	await confirmDelete(win);
	await expect(
		win.getByRole("button", { name: /Undo deletion/ }),
	).toBeVisible();
	assert.equal(readFileSync(join(child, "draft"), "utf8"), "safe");
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(win.locator("#page-2")).toBeVisible();
	assert.equal(readFileSync(join(child, "draft"), "utf8"), "safe");
	const db = fixtureDatabase(database);
	const data = db
		.prepare(
			"SELECT node AS page,rig,session,account FROM conversations JOIN links USING(rig) ORDER BY number",
		)
		.all();
	db.close();
	assert.deepEqual(
		data.map((r) => r.page),
		[1, 2, 2, 2],
	);
	assert.equal(inventory().length, 4);
	for (const [i, row] of data.entries()) {
		assert.equal(row.account, "personal");
		assert.equal(row.session, inventory()[i].sessionId);
		assert.equal(`rig-${row.rig}`, inventory()[i].name);
		assert.notEqual(row.rig, row.session);
	}
	await close();
});

test("changed CCAM selection and timeouts release the editor without launching", async (t) => {
	const { home, launch, create, title, close } = desktop(t);
	const { flag } = account(home);
	const win = await launch();
	await create();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await click("All conversations");
	await click("+ New");
	await click("New Claude");
	await expect(win.getByText("personal", { exact: true })).toBeVisible();
	flag("switch");
	await click("Start in background");
	await expect(win.getByText(/account changed/)).toBeVisible();
	flag("stall");
	await click("+ New");
	await click("New Claude");
	await expect(win.getByText(/CCAM installation/)).toBeVisible({
		timeout: 8000,
	});
	await click("Cancel");
	await win.locator("#page-1").click();
	await title().fill("Still editable");
	await close();
	assert.ok(!existsSync(join(home, "inventory.json")));
});

// Open can spend the conversation command's 12-second budget checking a
// missing helper. Wait for the actual outcome past that deadline.
async function expectUnverifiedAttachment(win) {
	await expect(win.getByText(/Attachment unverified/)).toBeVisible({
		timeout: 13_000,
	});
}

test("uncertain terminal creation survives a second core without a second space", async (t) => {
	const { home, database, profile, launch, create, close, title } = desktop(t);
	const { inventory } = account(home);
	const appPath = join(home, ".local/bin/herdr-app");
	writeFileSync(
		appPath,
		`#!/bin/sh
case "$1 $2" in
"ls ") echo '{"spaces":[]}' ;;
"do space.new") printf '%s\\n' "$3" >> "$HOME/creates"; exit 1 ;;
esac
`,
		{ mode: 0o700 },
	);
	let win = await launch();
	await create();
	await expect(title()).toBeEditable();
	const core = coreFixture(t, { home, database, profile });
	await core.startCore();
	for (const number of [1, 2]) {
		await seedChat(win, "claude");
		await expect(
			win
				.getByRole("group", { name: `Claude #${number}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const name = String.raw`Renderer "alpha" $x \path`;
	await title().fill(name);
	const open = () =>
		win
			.getByRole("group", { name: "Claude #2", exact: true })
			.locator(".session-open")
			.click();
	await open();
	await expect.poll(() => existsSync(join(home, "creates"))).toBe(true);
	const db = fixtureDatabase(database);
	const pending = () =>
		db
			.prepare("SELECT rig,session,nonce,pin FROM conversations WHERE number=2")
			.get();
	const original = pending();
	assert.ok(original.nonce);
	assert.equal(original.pin, null);
	await expect(title()).toBeEditable();
	await core.stopCore();
	await core.startCore();
	const second = execFileSync(
		resolve("target/debug/rig-core"),
		["bridge", database],
		{
			input: JSON.stringify({
				id: 1,
				op: "conversation",
				page: 1,
				request: { action: "open", key: original.rig },
			}),
			env: { HOME: home },
			timeout: 8000,
		},
	);
	assert.match(JSON.parse(second).value.message, /unverified/);
	await expectUnverifiedAttachment(win);
	await close();
	win = await reopenTab(await launch());
	await expect(title()).toBeEditable();
	await core.stopCore();
	await core.startCore();
	await open();
	await expectUnverifiedAttachment(win);
	assert.deepEqual(pending(), original);
	const creations = readFileSync(join(home, "creates"), "utf8")
		.trim()
		.split("\n");
	assert.equal(creations.length, 1);
	assert.equal(JSON.parse(creations[0]).name, "Rig #2");
	assert.deepEqual(JSON.parse(creations[0]).argv.slice(-2), [
		original.rig,
		original.nonce,
	]);
	assert.equal(inventory().length, 2);
	db.close();
	await close();
});

test("explicit profile refusal leaves no launch and allows a fresh start", async (t) => {
	const { home, launch, create, close, database } = desktop(t);
	const { flag, inventory } = account(home);
	const win = await launch();
	await create();
	flag("refuse");
	assert.match((await seedChat(win, "claude")).message, /Nothing was launched/);
	const db = fixtureDatabase(database);
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM conversations").get().n,
		0,
	);
	assert.ok(!existsSync(join(home, "inventory.json")));
	db.close();
	flag("refuse", false);
	await seedChat(win, "claude");
	await expect(
		win
			.getByRole("group", { name: "Claude #1", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	assert.equal(inventory().length, 1);
	await close();
});

for (const lost of [false, true])
	test(
		lost
			? "Losing the Herdr reservation reply never opens another terminal"
			: "Open retries a proven Herdr spawn refusal only on request",
		async (t) => {
			const d = desktop(t);
			const { home, database, launch, create, close } = d;
			const { inventory } = account(home);
			const app = join(home, ".local/bin/herdr-app");
			const log = join(home, "creates");
			writeFileSync(
				app,
				`#!/bin/sh
case "$1 $2" in
"ls ")
    if [ ! -e "$HOME/restored" ]; then /usr/bin/mv "$0" "$0.hidden" || exit 1; fi
    echo '{"spaces":[]}' ;;
"do space.new") echo "$3" >> "$HOME/creates"; echo '{"terminal":"t1"}' ;;
esac
`,
				{ mode: 0o700 },
			);
			let win = await launch();
			await create();
			await seedChat(win, "claude");
			const open = () =>
				win
					.getByRole("group", { name: "Claude #1", exact: true })
					.locator(".session-open")
					.click();
			await open();
			await expect(win.getByText(/Open again to retry/)).toBeVisible();
			const db = fixtureDatabase(database);
			t.after(() => db.close());
			const link = () =>
				db.prepare("SELECT rig,session,nonce,pin FROM conversations").get();
			const original = link();
			assert.equal(original.nonce, null);
			assert.equal(original.pin, null);
			assert.equal(original.session, inventory()[0].sessionId);
			await close();
			writeFileSync(join(home, "restored"), "");
			renameSync(`${app}.hidden`, app);
			win = await reopenTab(await launch());
			await rowAction(win, 0);
			await expect(win.getByText(/Live session found/)).toBeVisible();
			assert.ok(!existsSync(log));
			if (lost) {
				const core = coreFixture(t, d);
				await core.startCore();
				await d.saved();
				await core.cut("attempt", open, () => !!link().nonce);
				await expect(
					win.getByText(/Could not verify the operation/),
				).toBeVisible();
				const pending = link();
				await core.startCore();
				await d.saved();
				await open();
				await expectUnverifiedAttachment(win);
				assert.equal(existsSync(log), false);
				assert.deepEqual(link(), pending);
				await close();
				return;
			}
			await open();
			// The client started, but this fixture supplies no helper. Keep that attempt.
			await expectUnverifiedAttachment(win);
			const pending = link();
			assert.ok(pending.nonce);
			assert.deepEqual(
				pending,
				Object.assign(original, { nonce: pending.nonce }),
			);
			const requests = readFileSync(log, "utf8").trim().split("\n");
			assert.equal(requests.length, 1);
			assert.equal(JSON.parse(requests[0]).name, "Rig #1");
			assert.deepEqual(JSON.parse(requests[0]).argv.slice(-2), [
				pending.rig,
				pending.nonce,
			]);
			assert.equal(inventory().length, 1);
			await close();
		},
	);

test("managed directories isolate duplicate siblings and profiles and explain Claude trust", async (t) => {
	const { home, profile, launch, create, title, close, shot } = desktop(t);
	const { flag, inventory } = account(home);
	const second = join(home, "profile  $two & notes");
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	for (const [dir, id] of [
		[profile, "1"],
		[profile, "2"],
		[second, "1"],
	]) {
		if (dir === second) {
			await close();
			win = await launch(dir);
		}
		await create();
		await title().fill("Plan");
		if (id === "2") flag("switch");
		else if (dir === second) flag("switch", false);
		await click("All conversations");
		await click("+ New");
		await click("New Claude");
		let cwd = await plannedFolder(win, dir);
		await expect(win.locator(".trust-path")).toHaveText(
			join(dir, "conversations"),
		);
		await expect(win.locator(".launch")).toContainText("current and future");
		await expect(win.locator(".folder-path")).toHaveCSS(
			"white-space",
			"break-spaces",
		);
		await shot("claude-preview");
		await expect(win.locator(".launch b")).toHaveText(
			id === "2" ? "other" : "personal",
		);
		if (dir === second) {
			flag("untrusted");
			await click("Start in background");
			const message = win.locator(".conversation-notice");
			await expect(message).toContainText("CCAM personal");
			assert.ok(
				(await message.textContent()).includes(join(dir, "conversations")),
			);
			assert.ok(!(await message.textContent()).includes(cwd));
			assert.equal(inventory().length, 2);
			await expect(win.locator(".session")).toHaveCount(0);
			await shot("claude-trust");
			flag("untrusted", false);
			await click("Refresh list");
			await click("+ New");
			await click("New Claude");
			cwd = await plannedFolder(win, dir);
		}
		await click("Start in background");
		await expect(win.getByText(/Conversation added/)).toBeVisible();
		assert.equal(inventory().at(-1).cwd, cwd);
		const file = join(home, id === "2" ? "other" : "personal", ".claude.json");
		const { projects } = JSON.parse(readFileSync(file, "utf8"));
		assert.deepEqual(
			Object.keys(projects).sort(),
			(dir === second
				? [join(profile, "conversations"), join(second, "conversations")]
				: [join(profile, "conversations")]
			).sort(),
		);
		assert.equal(
			projects[join(dir, "conversations")].hasTrustDialogAccepted,
			true,
		);
	}
	assert.equal(inventory().length, 3);
	await close();
});

function fixtureRequest(home, database, op) {
	const profile = dirname(database);
	trial(profile, home);
	const cli = (args, input = "") =>
		JSON.parse(
			execFileSync(
				"target/debug/rig",
				["page", ...args.map(String), "--profile", profile],
				{ input, env: { HOME: home }, stdio: ["pipe", "pipe", "pipe"] },
			),
		);
	switch (op.op) {
		case "create":
			return {
				page: cli(["create", ...(op.parent ? ["--parent", op.parent] : [])]),
			};
		case "list":
			return { tree: cli(["tree"]) };
		case "save": {
			const { id, title, body, revision } = op.page;
			return cli(
				[
					"write",
					id,
					"--title",
					title,
					"--revision",
					revision ?? cli(["read", id]).revision,
				],
				body,
			);
		}
		case "change": {
			const { kind, id, roots } = op.change;
			const tree = cli([
				kind,
				id ?? roots[0],
				"--tree-version",
				op.treeVersion,
			]);
			return { status: "changed", tree };
		}
	}
	return JSON.parse(
		execFileSync("target/debug/rig-core", ["bridge", database], {
			input: JSON.stringify({ id: 1, ...op }),
			env: { HOME: home, PATH: "/usr/bin" },
			stdio: ["pipe", "pipe", "pipe"],
		}),
	).value;
}

test("managed paths refuse redirected databases, links and files", (t) => {
	const { home, profile, database } = desktop(t);
	account(home);
	mkdirSync(profile);
	const other = join(home, "another");
	mkdirSync(other);
	const create = { op: "create", token: "page" };
	const target = join(other, "pages.sqlite");
	fixtureRequest(home, target, create);
	const before = readFileSync(target);
	symlinkSync(target, database);
	assert.throws(() => fixtureRequest(home, database, create));
	assert.deepEqual(readFileSync(target), before);
	rmSync(database);
	fixtureRequest(home, database, create);
	const run = (request) =>
		fixtureRequest(home, database, { op: "conversation", page: 1, request });
	const parent = join(profile, "conversations");
	symlinkSync(other, parent);
	assert.match(run({ action: "preview" }).message, /cannot open/i);
	rmSync(parent);
	writeFileSync(parent, "data");
	assert.match(run({ action: "preview" }).message, /cannot open/i);
	assert.ok(!existsSync(join(home, "inventory.json")));
});

test("Claude trust lookalikes, missing inventory and conflicting jobs stay uncertain", (t) => {
	const { home, database, profile } = desktop(t);
	mkdirSync(profile);
	const { flag, inventory } = account(home);
	flag("untrusted");
	for (const [index, reason] of [
		"extra",
		"wrong-status",
		"stdout",
		"no-inventory",
		"conflict",
	].entries()) {
		flag(reason);
		fixtureRequest(home, database, { op: "create", token: reason });
		const run = (request) =>
			fixtureRequest(home, database, {
				op: "conversation",
				page: index + 1,
				request,
			});
		const { preview } = run({ action: "preview" });
		const result = run({ action: "start", preview, confirmed: false });
		assert.match(result.message, /Launch uncertain/);
		assert.equal(result.rows.at(-1).key, preview.key);
		assert.equal(result.rows.at(-1).bound, false);
		flag(reason, false);
	}
	assert.equal(inventory().length, 1);
});

test("Claude grants trust only on admitted Start and preserves account settings", (t) => {
	const { home, profile, database } = desktop(t);
	mkdirSync(profile);
	const { inventory, flag } = account(home);
	const dir = join(home, "personal");
	const file = join(dir, ".claude.json");
	const legacy = join(dir, ".config.json");
	const nodes = join(profile, "conversations");
	const lock = `${file}.lock`;
	fixtureRequest(home, database, { op: "create", token: "page" });
	const run = (request) =>
		fixtureRequest(home, database, { op: "conversation", page: 1, request });
	const preview = () => run({ action: "preview" }).preview;
	const start = (p = preview()) =>
		run({ action: "start", preview: p, confirmed: false });
	const fail = () => {
		const result = start();
		assert.match(result.message, /Nothing was launched/);
		assert.deepEqual(result.rows, []);
		assert.ok(!existsSync(join(home, "dispatched")));
		assert.ok(!existsSync(join(home, "inventory.json")));
	};
	const stale = preview();
	assert.ok(!existsSync(file));
	flag("remap");
	assert.match(start(stale).message, /changed/);
	flag("remap", false);
	assert.ok(!existsSync(file));
	assert.ok(!existsSync(join(home, "other", ".claude.json")));
	mkdirSync(lock);
	fail();
	assert.ok(existsSync(lock));
	rmSync(lock, { recursive: true });
	const target = join(home, "outside");
	writeFileSync(target, "{}");
	symlinkSync(target, file);
	fail();
	assert.equal(readFileSync(target, "utf8"), "{}");
	rmSync(file);
	for (const input of [
		"{",
		"null",
		'{"projects":null}',
		'{"projects":{},"projects":{}}',
		JSON.stringify({
			projects: { [nodes]: { hasTrustDialogAccepted: "false" } },
		}),
	]) {
		writeFileSync(file, input);
		fail();
		assert.equal(readFileSync(file, "utf8"), input);
		assert.ok(!existsSync(lock));
	}
	const initial = JSON.stringify({
		projects: {
			[nodes]: { keep: 23, hasTrustDialogAccepted: false },
			[`${nodes}2`]: { keep: true },
		},
		large: "big",
	}).replace('"big"', "12345678901234567890123456789");
	writeFileSync(file, initial);
	for (const mode of [0o400, 0o464]) {
		chmodSync(file, mode);
		fail();
		assert.equal(readFileSync(file, "utf8"), initial);
		assert.equal(statSync(file).mode & 0o777, mode);
		assert.ok(!existsSync(lock));
	}
	chmodSync(file, 0o600);
	const first = preview();
	const result = start(first);
	assert.ok(result.rows[0].bound);
	const after = readFileSync(file, "utf8");
	assert.ok(after.includes("12345678901234567890123456789"));
	assert.deepEqual(JSON.parse(after).projects, {
		[nodes]: { keep: 23, hasTrustDialogAccepted: true },
		[`${nodes}2`]: { keep: true },
	});
	const unchanged = `  ${after}`;
	writeFileSync(file, unchanged);
	assert.ok(start().rows.at(-1).bound);
	assert.equal(readFileSync(file, "utf8"), unchanged);
	writeFileSync(file, initial);
	start(first);
	for (const action of ["check", "open"]) run({ action, key: first.key });
	assert.equal(readFileSync(file, "utf8"), initial);
	assert.equal(inventory().length, 2);
	assert.ok(start().rows.at(-1).bound);
	assert.equal(inventory().length, 3);
	assert.equal(readFileSync(file, "utf8"), after);
	writeFileSync(legacy, "{}");
	writeFileSync(file, initial);
	assert.ok(start().rows.at(-1).bound);
	assert.equal(inventory().length, 4);
	assert.equal(readFileSync(file, "utf8"), initial);
	assert.deepEqual(JSON.parse(readFileSync(legacy, "utf8")), {
		projects: { [nodes]: { hasTrustDialogAccepted: true } },
	});
});

test("CCAM remap after Claude trust prevents dispatch until explicit retry", (t) => {
	const { home, profile, database } = desktop(t);
	mkdirSync(profile);
	const { flag, inventory } = account(home);
	fixtureRequest(home, database, { op: "create", token: "one" });
	const run = (request) =>
		fixtureRequest(home, database, { op: "conversation", page: 1, request });
	const start = () =>
		run({
			action: "start",
			preview: run({ action: "preview" }).preview,
			confirmed: false,
		});
	const log = join(home, "dispatched");
	flag("remap-after-grant");
	const result = start();
	assert.match(result.message, /recheck the CCAM account/);
	assert.deepEqual(result.rows, []);
	assert.ok(!existsSync(log));
	assert.ok(existsSync(join(home, "personal", ".claude.json")));
	assert.ok(!existsSync(join(home, "other", ".claude.json")));
	flag("remap-after-grant", false);
	assert.ok(start().rows[0].bound);
	assert.equal(readFileSync(log, "utf8"), "bg\n");
	assert.equal(inventory().length, 1);
});

test("provider commands never inherit the App profile", (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-providers-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const bin = join(home, ".local/bin");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(home, ".codex"));
	const database = join(home, "pages.sqlite");
	const run = (op) =>
		execFileSync(resolve("target/debug/rig-core"), ["bridge", database], {
			env: { HOME: home, RIG_PROFILE_DIR: join(home, "other") },
			input: JSON.stringify({ id: 1, ...op }),
			timeout: 8000,
		});
	fixtureRequest(home, database, { op: "create" });
	for (const [provider, name] of [
		["claude", "ccam"],
		["codex", "codex"],
	]) {
		writeFileSync(
			join(bin, name),
			'#!/bin/bash\nif [[ -v RIG_PROFILE_DIR ]]; then echo present; fi > "$HOME/probe"\nexit 1\n',
			{ mode: 0o700 },
		);
		const reply = run({
			op: "conversation",
			page: 1,
			request: { action: "preview", provider },
		});
		const probe = join(home, "probe");
		if (provider === "claude") {
			assert.equal(readFileSync(probe, "utf8"), "");
			rmSync(probe);
		} else {
			// No user bus here. The lifetime probe checks the service environment.
			assert.match(JSON.parse(reply).value.message, /systemd user manager/);
			assert.equal(existsSync(probe), false);
		}
	}
});

test("Rig sidebar selects an existing desktop profile without writes", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-sidebar-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const run = (env = {}, ok = false) => {
		const result = spawnSync(resolve("target/debug/rig-core"), ["--sidebar"], {
			cwd: home,
			env: { HOME: home, ...env },
			encoding: "utf8",
			timeout: 5000,
		});
		assert.equal(result.status, ok ? 0 : 1, result.stderr);
		assert.equal(result.stderr, "");
		const reply = JSON.parse(result.stdout);
		if (ok) assert.deepEqual(reply, { rows: [] });
		else {
			assert.ok(reply.error);
			assert.equal(reply.outcome, "notDispatched");
		}
	};
	run();
	assert.deepEqual(readdirSync(home), []);
	const profile = join(home, ".local/share/rig");
	const db = join(profile, "pages.sqlite");
	mkdirSync(profile, { recursive: true });
	run();
	assert.deepEqual(readdirSync(profile), []);
	await serve(profile, { HOME: home }).stop();
	const snapshot = readFileSync(db);
	run({}, true);
	run({ RIG_PROFILE_DIR: join(home, "missing") });
	run({ RIG_PROFILE_DIR: "relative" });
	run({ RIG_PROFILE: "legacy" });
	assert.ok(!existsSync(join(home, "missing")));
	const data = join(home, "other data");
	mkdirSync(data);
	symlinkSync(profile, join(data, "rig"));
	run({ XDG_DATA_HOME: data });
	run({ XDG_DATA_HOME: home, RIG_PROFILE_DIR: profile }, true);
	// Electron and Linux can resolve this alias to different existing directories.
	mkdirSync(join(home, "nested/sub"), { recursive: true });
	symlinkSync(join(home, "nested/sub"), join(home, "link"));
	symlinkSync(profile, join(home, "nested/profile"));
	copyFileSync(db, join(data, "pages.sqlite"));
	symlinkSync(data, join(home, "profile"));
	symlinkSync("link/../profile", join(home, "rig"));
	run({ XDG_DATA_HOME: home });
	run({ RIG_PROFILE_DIR: join(home, "rig") });
	assert.deepEqual(readFileSync(db), snapshot);
	for (const sql of ["PRAGMA user_version=5", "PRAGMA journal_mode=WAL"]) {
		writeFileSync(db, snapshot);
		const connection = fixtureDatabase(db);
		connection.exec(sql);
		connection.close();
		const before = readFileSync(db);
		run();
		assert.deepEqual(readFileSync(db), before);
		assert.deepEqual(readdirSync(profile).sort(), [".control", "pages.sqlite"]);
	}
});

test("Rig sidebar requires the current local attachment, including its selector", () => {
	const source = {
		binary: "/fixture/rig-core",
		database: "/fixture/pages.sqlite",
	};
	const nonce = crypto.randomUUID();
	const key = crypto.randomUUID();
	const row = {
		key,
		nonce,
		launch: [source.binary, "--attach", source.database, key, nonce],
		page: "Rendering",
		number: 22,
		created: 2,
		terminal: "t7",
		pid: 444,
		foreground: ["claude", "attach", "abcd1234"],
	};
	const t = {
		address: "t7",
		state: "live",
		created_ms: 2,
		foreground: { pid: 444, argv: row.foreground },
		argv: [source.binary, "--attach", source.database, key, row.nonce],
	};
	const a = {
		address: "t7",
		app: "claude-code",
		pane: "p",
		space: "s",
		tab: "b",
		title: `rig-${key}`,
	};
	const tab = { id: "b", named: false };
	const space = { id: "s", machine: null, tabs: [tab] };
	const pane = { pane: "p", terminal: "t7", tab: "b" };
	const match = (r = row, terminal = t, agent = a, s = space, p = pane) =>
		associations(
			source,
			sidebarRows(JSON.stringify({ rows: [r] })),
			[terminal],
			[agent],
			[s],
			[p],
		);
	const clipped = `${key.slice(0, 29)}...`;
	const codex = { ...row, codex: { shell: 888, titles: [key, clipped] } };
	const terminal = { ...t, pid: 888, title: clipped, foreground: undefined };
	const agent = { ...a, app: "codex", title: clipped };
	const installed = { binary: "/home/user/.local/bin/rig" };
	const display = (argv, rows = [codex]) =>
		associations(
			installed,
			sidebarRows(JSON.stringify({ rows })),
			[{ ...terminal, argv }],
			[agent],
			[space],
			[pane],
		);
	assert.equal(display(["shell", ...t.argv]).byAddress.size, 1);
	const retained = { ...codex, database: source.database, pageId: "1" };
	const fresh = { ...retained, launch: t.argv.with(0, "/current/rig-core") };
	const group = (r) => display(r.launch, [r]).byAddress.get("t7").group;
	assert.equal(group(retained), group(fresh));
	assert.notEqual(group(retained), group({ ...retained, pageId: "2" }));
	assert.equal(display(fresh.launch, [retained]).byAddress.size, 0);
	for (const index of t.argv.keys()) {
		const changed = t.argv.with(index, "/untrusted");
		assert.equal(display(changed).byAddress.size, 0);
		assert.equal(display(changed).candidates.size, 0);
	}
	for (const [index, value] of [
		"/other/rig-core",
		"--restore-codex",
		"/other/pages.sqlite",
		crypto.randomUUID(),
		crypto.randomUUID(),
	].entries()) {
		assert.equal(display(t.argv.with(index, value)).byAddress.size, 0);
	}
	assert.ok(candidate(terminal, installed));
	assert.equal(display(t.argv, []).candidates.size, 0);
	assert.equal(display(t.argv).candidates.has("t7"), true);
	const lookalike = [
		"other",
		"/other/rig-core",
		"--attach",
		"/other/pages.sqlite",
		crypto.randomUUID(),
		crypto.randomUUID(),
	];
	assert.ok(candidate({ ...terminal, argv: lookalike }, installed));
	assert.equal(display(lookalike, []).candidates.size, 0);
	assert.equal(display(lookalike).candidates.size, 0);
	assert.equal(
		associations(source, [], [t], [a], [space], [pane]).candidates.has("t7"),
		true,
	);
	assert.equal(display(t.argv).byAddress.size, 1);
	assert.equal(
		match(codex, terminal, agent).byAddress.get("t7").secondary,
		"Codex #22 · Rendering",
	);
	assert.equal(pendingTitle(clipped, "codex"), "Codex");
	for (const changed of [{ title: "another" }, { pid: 111 }, { created_ms: 3 }])
		assert.equal(
			match(codex, { ...terminal, ...changed }, agent).byAddress.size,
			0,
		);
	const current = match();
	assert.equal(current.byAddress.get("t7").secondary, "Claude #22 · Rendering");
	assert.equal(pendingTitle(a.title), "Claude");
	assert.ok(!JSON.stringify(current.bySpace.get("s")).includes(key));
	assert.equal(
		match(row, t, { ...a, pane_name: "Baking" }).byAddress.get("t7").primary,
		"Baking",
	);
	const named = (pageId, page = "Rendering", name = "Review lighting") =>
		match({ ...row, pageId, page, name }, t, {
			...a,
			pane_name: "Baking",
		}).byAddress.get("t7");
	assert.equal(named("1").primary, "Review lighting");
	assert.equal(
		named("1", "Rendering", "rig-deadbeef regression").primary,
		"rig-deadbeef regression",
	);
	assert.equal(named("1", "Rendering", `rig-${key}`).primary, "Baking");
	assert.equal(named("1").group, named("1", "Renamed").group);
	assert.notEqual(named("1").group, named("2").group);
	assert.equal(named(undefined).group, null);
	assert.equal(named("bad").group, null);
	for (const view of [
		match({ ...row, nonce: "old" }),
		match({ ...row, key: "wrong" }),
		match({ ...row, created: 1 }),
		match({ ...row, pid: 33 }),
		match({ ...row, foreground: ["claude", "attach", "abcd2345"] }),
		match(row, { ...t, foreground: { pid: 444, argv: ["claude", "agents"] } }),
		match(row, {
			...t,
			argv: [source.binary, "--attach", "/another", key, row.nonce],
		}),
		match(row, t, { ...a, app: "codex" }),
		match(row, t, a, { ...space, machine: "remote" }),
		match(row, t, a, space, { ...pane, tab: "moved" }),
		associations(source, [], [t], [a], [space], [pane]),
	]) {
		assert.equal(view.byAddress.size, 0);
		assert.equal(view.bySpace.size, 0);
	}
	const mixed = associations(
		source,
		[row],
		[t],
		[a, { ...a, address: "t8", app: "codex", pane: "q" }],
		[space],
		[pane, { ...pane, pane: "q", terminal: "t8" }],
	);
	assert.deepEqual([...mixed.byAddress.keys()], ["t7"]);
	assert.equal(mixed.bySpace.get("s").page, "Rendering");
	const two = associations(
		source,
		[
			row,
			{
				...row,
				terminal: "t9",
				key: "second",
				nonce: "next",
				launch: [...t.argv.slice(0, -2), "second", "next"],
				pid: 445,
				number: 23,
			},
		],
		[
			t,
			{
				...t,
				address: "t9",
				argv: [...t.argv.slice(0, -2), "second", "next"],
				foreground: { ...t.foreground, pid: 445 },
			},
		],
		[a, { ...a, address: "t9", pane: "q" }],
		[space],
		[pane, { ...pane, pane: "q", terminal: "t9" }],
	);
	assert.equal(two.byAddress.size, 2);
	assert.equal(two.bySpace.get("s"), null);
});

test("Rig Spaces preserve intervening rows and checkout families when folded", () => {
	const rows = [1, 2, 3, 4, 5, 6].map((id) => ({
		w: { id, active: id === 4 },
		tree: id === 6,
	}));
	const links = new Map([1, 2, 4, 5, 6].map((id) => [id, { group: "page" }]));
	const expanded = spaceRows(rows, links, new Set());
	assert.deepEqual(
		expanded.filter((r) => r.w),
		rows,
	);
	assert.deepEqual(
		expanded.filter((r) => r.members).map((r) => r.members.length),
		[2, 1],
	);
	const folded = spaceRows(rows, links, new Set(["page"]));
	assert.deepEqual(
		folded.map((r) => r.w?.id ?? "header"),
		["header", 3, "header", 5, 6],
	);
	assert.equal(
		folded.findIndex((r) => r.active),
		2,
	);
});

test("Priority keeps the most urgent effective member first and a folded page in place", () => {
	const links = new Map([
		["a", { group: "one" }],
		["b", { group: "one" }],
		["c", { group: "two" }],
	]);
	const item = (address, state) => ({
		agent: { address, status: "working" },
		state,
	});
	const a = item("a", "working"),
		b = item("b", "blocked"),
		c = item("c", "working"),
		ordinary = item("other", "done");
	const group = (rows, folded = new Set()) => priorityRows(rows, links, folded);
	const urgent = group([b, ordinary, c, a]);
	assert.deepEqual(
		urgent.map((r) => r.agent.address),
		["b", "other", "c"],
	);
	assert.deepEqual(urgent[0].visible, [b, a]);
	const folds = new Set([urgent[0].key]);
	const collapsed = group([b, ordinary, c, a], folds);
	assert.equal(collapsed[0].state, "blocked");
	assert.equal(collapsed[0].members.length, 2);
	assert.deepEqual(
		collapsed.flatMap((r) => r.visible ?? [r]),
		[ordinary, c],
	);
	const resolved = group([ordinary, c, a], folds);
	assert.equal(resolved[2].state, "working");
	assert.deepEqual(resolved[2].visible, []);
	const idle = item("a", "idle");
	assert.deepEqual(group([ordinary, idle], folds), [ordinary, idle]);
	idle.agent.pinned = true;
	assert.deepEqual(group([idle], folds)[0].visible, [idle]);
});

test("external children refresh in order without disturbing the editor or preview", async (t) => {
	const { home, database, profile, launch, rows, body, close, shot } =
		desktop(t);
	const { flag } = account(home);
	seedTree(t, profile, database, [
		[1, "a", "Root", `${"Paragraph\r\n".repeat(120)}End`, null],
	]);
	const win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	const add = (title, parent = 1) => {
		const { page } = fixtureRequest(home, database, {
			op: "create",
			token: title,
			parent,
		});
		fixtureRequest(home, database, {
			op: "save",
			page: { ...page, title, body: `${title} note` },
		});
	};
	await rows().first().click();
	await body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	const offset = () =>
		win.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await expect.poll(offset).toBeGreaterThan(1000);
	await win.evaluate(() => new Promise(requestAnimationFrame));
	const bottom = await offset();
	add("Zulu");
	add("Alpha");
	await expect(rows()).toHaveText(["Root", "Zulu", "Alpha"]);
	await expect(body()).toBeFocused();
	assert.equal(await offset(), bottom);
	assert.equal(await win.evaluate(() => getSelection().toString()), "End");
	await expect(win.getByRole("tab")).toHaveText(["Root"]);
	// CodeMirror normalizes CRLF. Reopening the unchanged note must retain its session.
	await rows().last().click();
	await rows().first().click();
	await expect.poll(offset).toBe(bottom);
	await body().focus();
	await expect
		.poll(() => win.evaluate(() => getSelection().toString()))
		.toBe("End");
	await rows().last().press("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Root", "Alpha", "Zulu"]);
	flag("lost");
	flag("hidden");
	assert.match((await seedChat(win, "claude")).message, /Launch uncertain/);
	await writeOnNode(win, "Review");
	const approval = win.locator(".node-start button");
	await approval.focus();
	add("Third");
	await expect(rows()).toHaveText(["Root", "Alpha", "Zulu", "Third"]);
	await expect(approval).toHaveText("Start another");
	await expect(approval).toBeFocused();
	await shot("external-children");
	await win.locator(".node-start textarea").fill("");
	await click("Collapse Root");
	add("Fourth");
	add("Other", null);
	await expect(rows()).toHaveText(["Root", "Other"]);
	await click("Expand Root");
	await expect(rows()).toHaveText([
		"Root",
		"Alpha",
		"Zulu",
		"Third",
		"Fourth",
		"Other",
	]);
	await rows().nth(4).click();
	await expect(body()).toHaveText("Fourth note");
	await close();
});

test("external saves refresh inactive notes without reviving stale history or replacing failed drafts", async (t) => {
	const {
		home,
		database,
		profile,
		launch,
		rows,
		title,
		body,
		saved,
		retry,
		close,
	} = desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "First", "Before", null],
		[2, "b", "Second", "", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	await body().press("Control+End");
	await win.keyboard.insertText(" edit");
	await saved();
	fixtureRequest(home, database, {
		op: "save",
		page: { id: 1, title: "Changed", body: "After" },
	});
	await rows().last().press("Alt+ArrowUp");
	await expect(rows()).toHaveText(["Second", "Changed"]);
	await expect(title()).toHaveValue("Changed");
	await expect(body()).toHaveText("After");
	await rows().first().click();
	await expect(rows()).toHaveText(["Second", "Changed"]);
	await rows().last().click();
	await expect(body()).toHaveText("After");
	await body().press("Control+z");
	await expect(body()).toHaveText("After");
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages WHEN OLD.id=1 BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await title().fill("Unsaved");
	await body().press("Control+End");
	await win.keyboard.insertText(" draft");
	await expect(win.getByRole("alert")).toContainText("save");
	await rows().first().click();
	fixtureRequest(home, database, { op: "create", token: "more", parent: 1 });
	await expect(rows()).toHaveText(["Second", "Unsaved", "Untitled"]);
	await rows().nth(1).click();
	await expect(body()).toHaveText("After draft");
	db.exec("DROP TRIGGER reject_save");
	await retry();
	await saved();
	await close();
	assert.equal(
		db.prepare("SELECT body FROM pages WHERE id=1").get().body,
		"After draft",
	);
});

test("external renames keep Go to anything on a valid page", async (t) => {
	const { home, profile, database, launch, title, close } = desktop(t);
	seedTree(t, profile, database, [
		[1, "a", "Root", "", null],
		[2, "b", "Target A", "", null],
		[3, "c", "Target B", "", null],
		[4, "d", "Target C", "", null],
	]);
	const win = await launch();
	await win.locator("button.page").first().click();
	const errors = [];
	win.on("pageerror", (error) => errors.push(error));
	const rename = (id, title) =>
		fixtureRequest(home, database, {
			op: "save",
			page: { id, title, body: "" },
		});
	await expect(
		win.getByRole("button", { name: "Go to anything", exact: true }),
	).toBeEnabled();
	await win.keyboard.press("Control+k");
	const query = win.getByRole("textbox", { name: "Go to a space" });
	const current = win.locator(".matches .highlight small");
	await query.fill("Target");
	await query.press("ArrowDown");
	await expect(current).toHaveText("#3");
	rename(2, "Other");
	await expect(win.locator(".matches button")).toHaveCount(2);
	await expect(current).toHaveText("#3");
	rename(3, "Renamed");
	await expect(current).toHaveText("#4");
	await expect(query).toBeFocused();
	await win.keyboard.press("Enter");
	await expect(title()).toHaveValue("Target C");
	await win.keyboard.press("Control+k");
	await query.fill("Renamed");
	await expect(current).toHaveText("#3");
	rename(3, "Gone");
	await expect(win.getByText("Nothing is called that.")).toBeVisible();
	await win.keyboard.press("Enter");
	await expect(query).toBeFocused();
	assert.deepEqual(errors, []);
	await close();
});

test("batch selection, drag, exact deletion and restart", async (t) => {
	const {
		home,
		profile,
		database,
		launch,
		close,
		shot,
		rows,
		title,
		body,
		retry,
		resize,
	} = desktop(t);
	const db = seedTree(t, profile, database, [
		[1, "a", "Journal", `${"Notes\n".repeat(140)}End`, null],
		[3, "b", "Work", "", null],
		[6, "c", "Plan", "", 3],
		[4, "d", "Hidden", "", 6],
		[5, "e", "Other", "", null],
		[2, "f", "Review", "", 5],
		[7, "g", "Target", "", null],
		[8, "h", "First", "", 7],
	]);
	let win = await launch();
	await win.locator("button.page").first().click();
	const row = (id) => win.locator(`#page-${id}`);
	const ctrl = (id) => row(id).click({ modifiers: ["Control"] });
	const selected = (...ids) =>
		expect(win.locator(".page[aria-pressed=true]")).toHaveText(ids);
	const key = (k) => win.keyboard.press(k);
	const heading = () => win.getByRole("dialog").getByRole("heading");
	const children = () =>
		db
			.prepare("SELECT id FROM pages WHERE parent_id=7 ORDER BY position")
			.all()
			.map((r) => r.id);
	await win.getByRole("button", { name: "Collapse Plan" }).click();
	await body().press("Control+End");
	await win.keyboard.insertText(" draft");
	const scroll = () =>
		win.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await expect.poll(scroll).toBeGreaterThan(1000);
	await win.evaluate(() => new Promise(requestAnimationFrame));
	const top = await scroll();
	await ctrl(2);
	await ctrl(2);
	await key("Delete");
	await expect(win.getByRole("dialog")).toHaveCount(0);
	await ctrl(2);
	await row(3).click({ modifiers: ["Shift"] });
	await selected("Work", "Plan", "Other", "Review");
	await ctrl(5);
	await selected("Work", "Plan", "Review");
	await expect(title()).toHaveValue("Journal");
	await expect(body()).toContainText("End draft");
	assert.equal(await scroll(), top);
	await key("Delete");
	await expect(heading()).toHaveText("Delete 4 nodes?");
	await key("Escape");
	await ctrl(1);
	await shot("batch");
	await ctrl(1);
	await body().press("Control+End");
	await key("Home");
	await key("Delete");
	await expect(body()).toContainText("nd draft");
	await key("Control+z");
	await expect(body()).toContainText("End draft");
	// Select Review before Work. Both click order and numeric order oppose tree order.
	await ctrl(3);
	await ctrl(3);
	await row(2).dragTo(row(6));
	await expect(win.getByRole("alert")).toHaveCount(0);
	assert.equal(
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id,
		5,
	);
	assert.deepEqual(children(), [8]);
	db.exec(
		"CREATE TRIGGER reject_move BEFORE UPDATE OF parent_id ON pages WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'blocked'); END",
	);
	await row(6).hover();
	await win.mouse.down();
	const box = await row(7).boundingBox();
	await win.mouse.move(box.x + 14, box.y + 14, { steps: 8 });
	await win.mouse.move(box.x + 16, box.y + 14);
	await expect(win.locator("[data-drop=inside]")).toHaveAttribute(
		"data-id",
		"7",
	);
	await shot("batch-drag");
	await win.mouse.up();
	await expect(win.getByRole("alert")).toContainText("move");
	assert.deepEqual(children(), [8]);
	db.exec("DROP TRIGGER reject_move");
	await retry();
	await expect(rows()).toHaveText([
		"Journal",
		"Other",
		"Target",
		"First",
		"Work",
		"Plan",
		"Review",
	]);
	assert.deepEqual(children(), [8, 3, 2]);
	await selected("Work", "Plan", "Review");
	await row(2).click({ button: "right" });
	await win.getByRole("button", { name: /Delete selection/ }).click();
	await expect(heading()).toHaveText("Delete 4 nodes?");
	await resize(620, 460);
	await shot("batch-delete");
	await win.getByRole("button", { name: "Cancel" }).click();
	await selected("Work", "Plan", "Review");
	await key("Delete");
	fixtureRequest(home, database, { op: "create", token: "late", parent: 4 });
	fixtureRequest(home, database, {
		op: "create",
		token: "marker",
		parent: null,
	});
	await expect(row(10)).toBeVisible();
	await confirmDelete(win);
	await expect(win.getByRole("alert")).toContainText("Nothing deleted");
	await selected("Work", "Plan", "Review");
	await key("Delete");
	await expect(heading()).toHaveText("Delete 5 nodes?");
	await confirmDelete(win);
	await expect(rows()).toHaveText([
		"Journal",
		"Other",
		"Target",
		"First",
		"Untitled",
	]);
	await expect(title()).toHaveValue("Journal");
	await close();
	win = await launch();
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await expect(row(2)).toBeFocused();
	await selected();
	assert.deepEqual(children(), [8, 3, 2]);
	await win.getByRole("button", { name: "Expand Plan" }).click();
	await expect(rows()).toHaveText([
		"Journal",
		"Other",
		"Target",
		"First",
		"Work",
		"Plan",
		"Hidden",
		"Untitled",
		"Review",
		"Untitled",
	]);
	await row(4).click();
	await ctrl(2);
	await ctrl(3);
	await key("Delete");
	await confirmDelete(win);
	await expect(row(10)).toBeFocused();
	await key("Control+z");
	await expect(row(2)).toBeFocused();
	await close();
});

test("a waiting external child cannot outlive a deleted parent", async (t) => {
	const { home, profile, database } = desktop(t);
	mkdirSync(profile);
	fixtureRequest(home, database, {
		op: "create",
		token: "parent",
		parent: null,
	});
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	db.exec("BEGIN IMMEDIATE; UPDATE pages SET deleted=1 WHERE id=1");
	const writer = spawn(
		"target/debug/rig",
		["page", "create", "--parent", "1", "--profile", profile],
		{
			env: { HOME: home, PATH: "/usr/bin" },
		},
	);
	t.after(() => writer.kill());
	const exit = once(writer, "close");
	let response = "";
	writer.stdout.on("data", (chunk) => {
		response += chunk;
	});
	writer.stdin.end("late");
	await waitingForLock(status(profile));
	db.exec("COMMIT");
	assert.deepEqual(await exit, [1, null]);
	assert.equal(JSON.parse(response).outcome, "rejected");
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM pages WHERE deleted IS NULL").get().n,
		0,
	);
});

function nameConversations(database, name) {
	const db = fixtureDatabase(database);

	db.prepare(
		"INSERT INTO conversation_names SELECT rig,? FROM conversations",
	).run(name);
	return db;
}

for (const phase of ["status", "resume", "saturated", "disconnect"])
	test(`Closing Chat releases the live socket during ${phase}`, async (t) => {
		const d = desktop(t);
		const daemon = await sharedDaemon(t, d.home);
		fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
		const win = await d.launch();
		const click = (name) =>
			win.getByRole("button", { name, exact: true }).click();
		await d.create();
		await seedChat(win, "codex");
		await expect(win.locator(".session-open")).toBeVisible();
		const [a] = daemon.threads.values();
		a.status = { type: "active", activeFlags: [] };
		a.turns = [
			{
				...assignmentTurn(crypto.randomUUID(), "Read this"),
				status: "inProgress",
				completedAt: null,
			},
		];
		daemon.holdStatus = phase !== "resume";
		daemon.stallResume = phase === "resume";
		const resumed = () =>
			daemon.calls.filter((c) => c.method === "thread/resume").length;
		await win.locator(".session-open").first().click();
		await expect
			.poll(() => (daemon.holdStatus ? !!daemon.status : resumed() === 1))
			.toBe(true);
		daemon.details = [];
		if (phase === "saturated" || phase === "disconnect") {
			const db = fixtureDatabase(d.database);
			const { rig } = db.prepare("SELECT rig FROM conversations").get();
			db.close();
			await win.evaluate(
				({ rig, turn }) => {
					for (const item of ["a", "b", "c"])
						void window.pages.talk(rig, { kind: "detail", turn, item });
				},
				{ rig, turn: a.turns[0].id },
			);
			await expect.poll(() => daemon.details.length).toBe(3);
		}
		if (phase === "disconnect") await d.crash();
		else await click("Journal");
		await expect.poll(() => daemon.left, { timeout: 1800 }).toBe(true);
		for (const release of daemon.details) release();
		assert.equal(resumed(), daemon.holdStatus ? 0 : 1);
		if (phase !== "disconnect") await d.close();
	});

test("Codex panel keeps drafts and receipts with their original conversation", async (t) => {
	const {
		home,
		profile,

		probe,
		launch,
		database,
		create,
		title,
		body,

		resize,
		shot,
		close,
		rows,
	} = desktop(t);
	const daemon = await sharedDaemon(t, home);
	fixtures.set(profile, serve(profile, { HOME: home }, false));
	let win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	await title().fill("Notes");
	await create();
	await title().fill("Authentication");
	for (let i = 1; i <= 2; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	await close();
	const db = nameConversations(database, "Session tests");
	win = await reopenTab(await launch(), 1);
	t.after(() => db.close());
	const sessions = win.locator(".session");
	await expect(sessions.getByText("Session tests")).toHaveCount(2);
	const open = (i) => sessions.nth(i).getByText("Session tests").click();
	const [a, b] = daemon.threads.values();
	function turn(text, answer, clientId = crypto.randomUUID()) {
		return {
			id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
			completedAt: 12,
			status: "completed",
			items: [
				{ type: "userMessage", clientId, content: [{ type: "text", text }] },
				{ type: "agentMessage", phase: "final_answer", text: answer },
			],
		};
	}
	const text = " Check the refresh path.\nInclude both tabs. ✓\n";
	a.turns = [turn(text, "Earlier result <img src=x>")];
	b.turns = [turn("Which tests passed?", "Both tabs stayed signed in.")];
	const draft = win.getByRole("textbox", { name: "Message" });
	const panel = win.getByRole("region", { name: "Codex conversation" });
	const history = panel.locator(".history");
	const send = button("Send");

	const adds = () =>
		daemon.calls
			.filter((c) => c.method === "thread/queue/add")
			.map((c) => c.params);
	await open(0);
	await expect(history).toContainText("<img src=x>");
	await expect(history.locator("img")).toHaveCount(0);
	await draft.fill(text);
	daemon.hold = a.id;
	await button("Journal").click();
	await button("Chat").click();
	await expect.poll(() => typeof daemon.release).toBe("function");
	await open(1);
	await expect(history).toContainText("Both tabs");
	await draft.fill("Keep this draft");
	daemon.hold = null;
	a.turns = [...a.turns, turn("Try again", "Updated result")];
	daemon.changed(a);
	await open(0);
	await expect(history).toContainText("Updated result");
	daemon.release();
	await expect(history).toContainText("Updated result");
	await expect(draft).toHaveValue(text);
	await button("When it has time").click();
	let finish;
	daemon.add = (params, reply) => {
		finish = () => reply({ queuedSubmission: { ...params, id: "accepted" } });
	};
	await send.dblclick();
	await expect.poll(() => adds().length).toBe(1);
	assert.equal(adds()[0].threadId, a.id);
	assert.deepEqual(adds()[0].input, [{ type: "text", text }]);
	await open(1);
	await expect(draft).toHaveValue("Keep this draft");
	await body().click();
	await win.keyboard.insertText("Check token rotation");
	await expect
		.poll(
			() =>
				db.prepare("SELECT body FROM pages WHERE title='Authentication'").get()
					.body,
		)
		.toContain("Check token rotation");
	assert.equal(probe().status, "healthy");
	await rows().getByText("Notes").click();
	await expect(panel).toHaveCount(0);
	await rows().getByText("Authentication").click();
	await open(0);
	await expect(draft).toBeEditable();
	await expect(panel).toContainText("Sending");
	await open(1);
	finish();
	await expect(draft).toHaveValue("Keep this draft");
	await open(0);
	await expect(panel).toContainText("Queued");
	await expect(draft).toHaveValue("");
	await expect(history).toContainText("Updated result");
	daemon.fault = "id";
	await button("Journal").click();
	await button("Chat").click();
	await expect(panel).toContainText("Showing earlier history");
	await expect(panel).toContainText("Queued");
	daemon.fault = "";
	a.turns.push(
		turn(
			text,
			"Only one request rotated the token. Both tabs received the updated session.",
			adds()[0].clientUserMessageId,
		),
	);
	daemon.changed(a);
	await expect(history).toContainText("Only one request");
	await expect(panel.locator(".outgoing")).toHaveCount(0);
	await draft.fill("What about expired sessions?");
	await shot("chat");
	await resize(760, 680);
	await shot("chat-compact");
	await resize(1120, 760);
	daemon.add = (_params, _reply, drop) => drop();
	await button("When it has time").click();
	await send.click();
	await expect(panel.locator(".outgoing")).toContainText("Checking");
	assert.equal(adds().length, 2);
	await close();
	assert.equal(
		readdirSync(profile).filter((n) => n.startsWith(".chat-")).length,
		0,
	);
	const reopened = await launch();
	await reopened
		.getByRole("button", { name: /Check delivery/ })
		.first()
		.click();
	await expect(reopened.getByRole("textbox", { name: "Message" })).toHaveValue(
		"",
	);
	// Act can return both bubbles before the transcript replaces the first.
	await expect(reopened.locator(".history")).toContainText(
		"Only one request rotated",
	);
	await expect(reopened.locator(".outgoing")).toHaveCount(1);
	await expect(reopened.locator(".outgoing")).toContainText(
		"What about expired sessions?",
	);
	assert.equal(adds().length, 2);
	await close();
});

async function busyConversation(t) {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const start = () =>
		fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	start();
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await button("Pause wakes").click();
	await expect(button("Resume wakes")).toBeVisible();
	await d.create();
	await seedChat(win, "codex");
	await expect(win.locator(".session-open")).toBeVisible();
	const [thread] = daemon.threads.values();
	const turn = assignmentTurn(crypto.randomUUID(), "Work in progress");
	turn.id = "01951395-4217-7000-8000-0123456789ab";
	thread.turns = [{ ...turn, status: "inProgress", completedAt: null }];
	thread.status = { type: "active", activeFlags: [] };
	daemon.changed(thread);
	await win.locator(".session-open").click();
	await expect(button("Stop")).toBeVisible();
	const field = win.getByRole("textbox", { name: "Message" });
	async function later(words) {
		await field.fill(words);
		await button("When it has time").click();
		await button("Send").click();
		await expect(field).toHaveValue("");
		await expect(
			win
				.locator(".outgoing")
				.filter({ hasText: words.slice(0, 12) })
				.locator(".remove-queued"),
		).toBeVisible();
	}
	function end(change = {}) {
		thread.turns = [{ ...turn, ...change }];
		thread.status = { type: "idle" };
		daemon.changed(thread);
	}
	return { d, win, daemon, start, later, end, field };
}

async function askPerson({ d, daemon }, text) {
	const [actor] = daemon.threads.values();
	const request = crypto.randomUUID();
	await promisify(execFile)(
		resolve("target/debug/rig"),
		[
			"conversation",
			"send",
			"user",
			text,
			"--why",
			"Route",
			"--request-id",
			request,
			"--profile",
			d.profile,
		],
		{
			cwd: actor.cwd,
			env: {
				HOME: d.home,
				CODEX_SESSION_ID: actor.id,
				CODEX_THREAD_ID: actor.id,
			},
			timeout: 5000,
		},
	);
	return request;
}

async function openQuestions({ win, d }) {
	await win
		.getByRole("button", { name: "Conversations", exact: true })
		.first()
		.click();
	await win.keyboard.press("Control+Shift+n");
	return secondWindow(d);
}

const question = (w, id) => w.locator(`.letter[data-request="${id}"]`);

test("Reply settles just its question at acceptance and Remove reopens it in both windows", async (t) => {
	const chat = await busyConversation(t);
	const { win, d, later, field } = chat;
	const id = await askPerson(chat, "First choice?");
	const other = await openQuestions(chat);
	await question(win, id).getByRole("button", { name: "Reply" }).click();
	await expect(field).toBeFocused();
	await expect(
		win.getByRole("button", { name: "Now", exact: true }),
	).toHaveAttribute("aria-pressed", "true");
	const sibling = await askPerson(chat, "One more choice?");
	await expect(
		other.locator('section[aria-label="Your turn"] h2 span'),
	).toHaveText("2");
	await expect(win.locator(".reply-target")).toContainText("First choice?");
	await later("Take the shorter route.");
	await expect(question(other, id)).toHaveCount(0);
	await expect(question(other, sibling)).toBeVisible();
	await expect(other.locator(".db-toggle")).toHaveText("For you 1");
	await expect(win.locator(".reply-target")).toHaveCount(0);
	await win.locator(".remove-queued").click();
	await expect(question(other, id)).toContainText("Reply removed");
	await win
		.getByRole("button", { name: "Conversations", exact: true })
		.first()
		.click();
	for (const w of [win, other]) {
		await expect(question(w, id)).toContainText("Reply removed");
		await expect(question(w, sibling).locator(".reply-issue")).toHaveCount(0);
		await expect(w.locator(".db-toggle")).toHaveText("For you 2");
	}
	await d.close();
});

for (const [outcome, reason] of [
	["refusal", "Reply refused"],
	["unsaved refusal", "Rig couldn't save the refusal."],
	["lost reply", "Delivery uncertain"],
	["accepted", null],
]) {
	test(`Reply clears before a steer returns and handles ${outcome}`, async (t) => {
		const chat = await busyConversation(t);
		const { win, d, field, daemon } = chat;
		const id = await askPerson(chat, "Which path?");
		const sibling = await askPerson(chat, "Other choice?");
		const other = await openQuestions(chat);
		const db = fixtureDatabase(d.database);
		t.after(() => db.close());
		if (outcome === "unsaved refusal")
			db.exec(
				"CREATE TRIGGER full BEFORE UPDATE OF evidence ON attempt BEGIN SELECT RAISE(ABORT,'full'); END",
			);
		await question(win, id).getByRole("button", { name: "Reply" }).click();
		await expect(question(other, id)).toBeVisible();
		let finish;
		daemon.steer = (args, ok, refuse, drop) => {
			assert.equal(args.input[0].text, "The northern pass");
			finish =
				outcome === "accepted"
					? () => ok({})
					: outcome === "lost reply"
						? drop
						: refuse;
		};
		await field.fill("The northern pass");
		await win.getByRole("button", { name: "Send", exact: true }).click();
		await expect.poll(() => !!finish).toBe(true);
		await expect(question(other, id)).toHaveCount(0);
		await expect(other.locator(".db-toggle")).toHaveText("For you 1");
		await expect(question(other, sibling)).toBeVisible();
		finish();
		if (reason) {
			await expect(question(other, id)).toContainText(reason);
			await expect(other.locator(".db-toggle")).toHaveText("For you 2");
		} else {
			await expect
				.poll(
					() =>
						db
							.prepare("SELECT confirmed FROM mail_status WHERE reply_to=?")
							.get(id)?.confirmed,
				)
				.toBe(1);
			await expect(question(other, id)).toHaveCount(0);
		}
		await expect(win.locator(".outgoing")).toContainText("The northern pass");
		assert.equal(
			daemon.calls.filter((c) => c.method === "turn/steer").length,
			1,
		);
		await d.close();
	});
}

test("an opposite-window Done prevents a stale Reply and keeps the draft until Cancel reply", async (t) => {
	const chat = await busyConversation(t);
	const { win, d, field } = chat;
	const id = await askPerson(chat, "Check the bridge?");
	const other = await openQuestions(chat);
	await question(win, id).getByRole("button", { name: "Reply" }).click();
	await expect(field).toBeFocused();
	await question(other, id).getByRole("button", { name: "Done" }).click();
	await expect(question(other, id)).toHaveCount(0);
	await win.getByRole("button", { name: "When it has time" }).click();
	const words = "Leave this with me.";
	await field.fill(words);
	await win.getByRole("button", { name: "Send", exact: true }).click();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	await expect
		.poll(
			() =>
				db.prepare("SELECT reply_to FROM draft WHERE text=?").get(words)
					?.reply_to,
		)
		.toBe(id);
	await expect(win.locator(".write-box")).toContainText("already handled");
	await expect(field).toHaveValue(words);
	await win.getByRole("button", { name: "Cancel reply" }).click();
	await expect
		.poll(
			() =>
				db.prepare("SELECT reply_to FROM draft WHERE text=?").get(words)
					?.reply_to,
		)
		.toBe(null);
	await expect(field).toHaveValue(words);
	await expect(win.locator(".write-box")).not.toContainText("already handled");
	assert.equal(
		db
			.prepare("SELECT count(*) AS count FROM team_mail WHERE sender IS NULL")
			.get().count,
		0,
	);
	await d.close();
});

test("a restored reply keeps the question and only a generated preview hides the envelope", async (t) => {
	const chat = await busyConversation(t);
	const { win, d, field, end, daemon } = chat;
	const id = await askPerson(chat, "Back up?");
	await win
		.getByRole("button", { name: "Conversations", exact: true })
		.first()
		.click();
	await question(win, id).getByRole("button", { name: "Reply" }).click();
	await field.fill("After restart");
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	chat.start();
	const w = await d.launch();
	await reopenTab(w, 1);
	await expect(w.locator(".reply-target")).toContainText("Back up?");
	const restored = w.getByRole("textbox", { name: "Message" });
	await expect(restored).toHaveValue("After restart");
	await w
		.getByRole("button", { name: "When it has time", exact: true })
		.click();
	await w.getByRole("button", { name: "Send", exact: true }).click();
	await expect(w.locator(".remove-queued")).toBeEnabled();
	await restored.fill("Measure the height too");
	await w
		.getByRole("button", { name: "When it has time", exact: true })
		.click();
	await w.getByRole("button", { name: "Send", exact: true }).click();
	await expect(w.locator(".remove-queued")).toHaveCount(2);
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	const [thread] = daemon.threads.values();
	let delivery;
	daemon.add = (p, reply) => {
		delivery = assignmentTurn(p.clientUserMessageId, p.input[0].text);
		thread.turns.push({ ...delivery, status: "inProgress", completedAt: null });
		thread.status = { type: "active", activeFlags: [] };
		reply({ queuedSubmission: { ...p, id: "saved-words" } });
		daemon.changed(thread);
	};
	end();
	await expect(w.locator(".read-delivery .letter-words")).toHaveText([
		"After restart",
		"Measure the height too",
	]);
	const preview = () => db.prepare("SELECT turn,line FROM see").get();
	await expect.poll(() => preview().turn).toBe(delivery.id);
	assert.equal(preview().line, null);
	const native = assignmentTurn(
		crypto.randomUUID(),
		delivery.items[0].content[0].text,
	);
	thread.turns.splice(-1, 1, delivery, {
		...native,
		status: "inProgress",
		completedAt: null,
	});
	daemon.changed(thread);
	await expect.poll(() => preview().line).toContain("From Mathieu");
	await d.close();
});

for (const late of [
	"original queued",
	"delete reply lost",
	"original read",
	"retry read",
]) {
	test(`Reply follows late evidence after a lost receipt and a retry: ${late}`, async (t) => {
		const chat = await busyConversation(t);
		const { d, win, daemon, later, end } = chat;
		const id = await askPerson(chat, "Which route?");
		const other = await openQuestions(chat);
		await question(win, id).getByRole("button", { name: "Reply" }).click();
		await later("Via the harbour");
		await later("Return over the hill");
		const [thread] = daemon.threads.values();
		const entries = [];
		daemon.add = (params, reply, drop) => {
			const entry = { ...params, id: String(entries.length + 1) };
			entries.push(entry);
			if (entries.length === 1) return drop();
			daemon.queue = [entry];
			reply({ queuedSubmission: entry });
		};
		end();
		await expect.poll(() => entries.length).toBe(1);
		await expect(question(other, id)).toContainText("Delivery uncertain");
		daemon.changed(thread);
		await win.getByRole("button", { name: "Send again" }).click();
		await win.getByRole("button", { name: "Send anyway" }).click();
		await expect.poll(() => entries.length).toBe(2);
		await expect(question(other, id)).toHaveCount(0);
		if (late !== "retry read") {
			daemon.queue = entries.slice();
			daemon.changed(thread);
			const remove = win.locator(".outgoing .remove-queued");
			await expect(remove).toHaveCount(2);
			await remove.last().click();
			await expect(remove).toHaveCount(1);
			assert.equal(daemon.queue[0].id, "1");
			const db = fixtureDatabase(d.database);
			t.after(() => db.close());
			await expect
				.poll(
					() =>
						db
							.prepare("SELECT delivery FROM mail_status WHERE reply_to=?")
							.get(id)?.delivery,
				)
				.toBe("queued");
			await expect(question(other, id)).toHaveCount(0);
			if (late === "original queued" || late === "delete reply lost") {
				daemon.loseDelete = late === "delete reply lost";
				await remove.click();
				await expect(question(other, id)).toContainText(
					daemon.loseDelete ? "Delivery uncertain" : "Reply removed",
				);
			}
		}
		if (late !== "original queued") {
			await chat.field.fill("My next draft");
			daemon.queue = [];
			const delivered = late === "retry read" ? entries[1] : entries[0];
			thread.turns.push(
				assignmentTurn(delivered.clientUserMessageId, delivered.input[0].text),
			);
			daemon.changed(thread);
			const words = ["Via the harbour", "Return over the hill"];
			await expect(win.locator(".outgoing")).toHaveCount(0);
			await expect(win.locator(".read-delivery .letter-words")).toHaveText(
				words,
			);
			if (late === "retry read") {
				// Losing a later scan of the original cannot undo the retry's read.
				const db = fixtureDatabase(d.database);
				t.after(() => db.close());
				daemon.holdProof = true;
				daemon.changed(thread);
				await expect
					.poll(
						() =>
							db
								.prepare("SELECT diagnostic FROM attempt WHERE client=?")
								.get(entries[0].clientUserMessageId)?.diagnostic,
						{ timeout: 9000 },
					)
					.toContain("Timed out");
			}
			await win
				.getByRole("button", { name: "Conversations", exact: true })
				.first()
				.click();
			await win.locator(".db-name a").first().click();
			await expect(win.locator(".read-delivery .letter-words")).toHaveText(
				words,
			);
			await expect(chat.field).toHaveValue("My next draft");
			await expect(question(other, id)).toHaveCount(0);
		}
		assert.equal(entries.length, 2);
		await d.close();
	});
}

test("a late receipt turns an earlier Rig disclosure into the original cards in place", async (t) => {
	const { d, win, daemon, later, end } = await busyConversation(t);
	await later("Keep the budget");
	await later("Also measure shadows");
	const [thread] = daemon.threads.values();
	let merged;
	daemon.add = (p, reply) => {
		merged = assignmentTurn(p.clientUserMessageId, p.input[0].text);
		daemon.queue = [{ ...p, id: "combined" }];
		reply({ queuedSubmission: daemon.queue[0] });
	};
	end();
	const pending = win.locator(".outgoing[data-attempt]");
	await expect(pending).toContainText("Queued");
	// The queue entry is consumed after the submission lane has returned.
	daemon.queue = [];
	daemon.holdProof = true;
	const trailing = Array.from({ length: 12 }, (_, i) =>
		assignmentTurn(crypto.randomUUID(), `After delivery ${i}`),
	);
	thread.turns.push(merged, ...trailing);
	daemon.changed(thread);
	await expect(
		win.getByText("After delivery 11", { exact: true }),
	).toBeVisible();
	// The reader keeps the original turn loaded, now on the previous page.
	await expect(win.getByText("Work in progress", { exact: true })).toHaveCount(
		1,
	);
	const item = win.locator(".read-delivery:not(.outgoing .read-delivery)");
	await expect(item.locator("summary")).toHaveText("Rig delivery");
	const words = ["Keep the budget", "Also measure shadows"];
	await expect(pending.locator(".letter-words")).toHaveText(words);
	await expect(item.locator("pre")).toBeHidden();
	await expect(pending).toContainText("Timed out", { timeout: 9000 });
	await expect(pending.locator(".letter-words")).toHaveText(words);
	daemon.holdProof = false;
	daemon.changed(thread);
	await expect(item.locator(".letter-words")).toHaveText(words);
	await expect(win.locator(".outgoing")).toHaveCount(0);
	await expect(item.locator("pre")).toBeHidden();
	await item.locator("summary").click();
	await expect(item.locator("pre")).toContainText("From Mathieu");
	await d.close();
});

test("one double click closes one personal message, and both windows show the other", async (t) => {
	const chat = await busyConversation(t);
	const { d, win } = chat;
	for (const text of ["Choice A", "Choice B"]) await askPerson(chat, text);
	const other = await openQuestions(chat);
	const done = win
		.locator(".letter")
		.getByRole("button", { name: "Done", exact: true });
	await expect(done).toHaveCount(2);
	const rect = await done.first().boundingBox();
	await win.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
	await expect(done).toHaveCount(1);
	assert.deepEqual(await done.boundingBox(), rect);
	await win.mouse.down({ clickCount: 2 });
	await win.mouse.up({ clickCount: 2 });
	for (const w of [win, other]) {
		await expect(w.locator(".pilot-choice.letter")).toContainText("Choice B");
		await expect(w.locator(".rail-space em")).toContainText("1");
	}
	await done.press("Enter");
	for (const w of [win, other])
		await expect(w.locator(".pilot-choice.letter")).toHaveCount(0);
	await d.close();
});

test("One activity sweep still takes three observer reads per chat at 100 chats", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	const db = seedTree(t, d.profile, d.database, []);
	await stopTrial(d.profile, "SIGKILL");
	const root = join(d.home, ".codex");
	const insert = db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,?,'codex',?,?,'Local')",
	);
	for (let i = 0; i < 100; i++) {
		const id = crypto.randomUUID(),
			rig = crypto.randomUUID(),
			cwd = join(d.profile, "conversations", rig);
		mkdirSync(cwd, { recursive: true });
		const path = join(
			root,
			"sessions",
			`rollout-2026-01-02T03-04-05-${id}.jsonl`,
		);
		writeFileSync(path, "{}");
		daemon.threads.set(id, {
			id,
			sessionId: id,
			cwd,
			path,
			ephemeral: false,
			status: { type: "idle" },
			turns: [assignmentTurn(crypto.randomUUID(), "Done")],
		});
		insert.run(rig, `conversations/${rig}`, root, id);
	}
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	await d.launch();
	await expect
		.poll(
			() =>
				db.prepare("SELECT count(*) AS n FROM see WHERE activity=15").get().n,
		)
		.toBe(100);
	const reads = daemon.calls.filter(
		(c) => c.observer && c.method.startsWith("thread/"),
	);
	assert.equal(reads.length, 300);
	for (const id of daemon.threads.keys()) {
		assert.deepEqual(
			reads.filter((c) => c.params.threadId === id).map((c) => c.method),
			["thread/read", "thread/goal/get", "thread/turns/list"],
		);
	}
	await d.close();
});

test("A quiet working chat stays put and clears its mark on activity within the same turn", async (t) => {
	const { win, daemon, d } = await busyConversation(t);
	const [thread] = daemon.threads.values();
	const now = Math.floor(Date.now() / 1000);
	thread.turns[0].startedAt = now - 7200;
	thread.updatedAt = now - 2050;
	daemon.changed(thread);
	await expect(win.locator(".chat .quiet-time")).toHaveText(
		"No activity for 34 min",
	);
	await win.getByRole("button", { name: "Conversations", exact: true }).click();
	const row = win.locator(".db-row[data-id='1']");
	await expect(row).toHaveAttribute("data-section", "Working");
	await expect(row).toContainText("No activity for 34 min");
	await d.shot("quiet");
	await d.resize(560, 360);
	await d.shot("quiet-small");
	thread.updatedAt = now;
	daemon.changed(thread);
	await expect(row.locator(".quiet-time")).toHaveCount(0);
	await expect(row).toHaveAttribute("data-section", "Working");
	await d.close();
});

test("Edit takes the composer in the initiating window", async (t) => {
	const { d, win, later, field } = await busyConversation(t);
	await later("Original");
	await field.fill("Parked");
	await win.keyboard.press("Control+Shift+n");
	const other = await secondWindow(d);
	await other.locator("#page-1").click();
	await other.locator(".session-open").click();
	const button = (name) => other.getByRole("button", { name, exact: true });
	const input = other.getByRole("textbox", { name: "Message" });
	for (const action of ["Cancel edit", "Save changes"]) {
		await button("Edit").click();
		await expect(input).toBeFocused();
		await expect(input).toBeEditable();
		await input.fill("Revised");
		await button(action).click();
		await expect(input).toHaveValue("Parked");
		await expect(input).toBeEditable();
		await expect(win.locator(".outgoing")).toContainText(
			action === "Cancel edit" ? "Original" : "Revised",
		);
	}
	await d.close();
});

test("Edit keeps waiting order and preserves a draft when delivery wins", async (t) => {
	const { d, win, later, field, daemon, end } = await busyConversation(t);
	const button = (name) => win.getByRole("button", { name, exact: true });
	await later("Check the dock");
	await later("Confirm the route");
	await field.fill("My next message");
	await button("Edit").first().click();
	await expect(field).toHaveValue("Check the dock");
	await field.fill("Check the north dock");
	await d.shot("editing");
	await d.resize(560, 480);
	await d.shot("editing-small");
	await button("Save changes").click();
	await expect(field).toHaveValue("My next message");
	await expect(win.locator(".outgoing").first()).toContainText(
		"Check the north dock",
	);
	await button("Edit").last().click();
	await field.fill("Keep this revision");
	daemon.add = (p, reply) =>
		reply({ queuedSubmission: { ...p, id: "waiting" } });
	end({ completedAt: Math.floor(Date.now() / 1000) });
	await expect(button("Append to draft")).toBeVisible();
	await expect(field).toHaveValue("Keep this revision");
	await d.shot("claimed-small");
	await field.press("Enter");
	const append = button("Append to draft");
	const box = await append.boundingBox();
	await append.dblclick({ position: { x: box.width - 8, y: box.height / 2 } });
	await expect(field).toHaveValue("My next message\n\nKeep this revision");
	const sends = daemon.calls.filter((c) => c.method === "thread/queue/add");
	assert.equal(sends.length, 1);
	assert.match(
		sends[0].params.input[0].text,
		/Check the north dock[\s\S]*Confirm the route/,
	);
	await d.close();
});

test("Remove speaks in both windows and a second click cannot remove the next message", async (t) => {
	const { d, win, later, field, daemon } = await busyConversation(t);
	await later("First note");
	await later("Other note");
	await win.keyboard.press("Control+Shift+n");
	const other = await secondWindow(d);
	await other.locator("#page-1").click();
	await other.locator(".session-open").click();
	await expect(other.locator(".write-box .edit-here")).toBeVisible();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	db.exec(
		"CREATE TRIGGER full BEFORE UPDATE OF closed ON team_mail BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	const remove = other.locator(".outgoing .remove-queued");
	await remove.first().click();
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("Couldn’t remove");
	await field.fill("The next draft");
	await expect
		.poll(() => db.prepare("SELECT text FROM draft").get()?.text)
		.toBe("The next draft");
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("Couldn’t remove");
	db.exec("DROP TRIGGER full");
	const rect = await remove.first().boundingBox();
	await other.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
	await expect(remove).toHaveCount(1);
	await expect(win.locator(".outgoing")).toContainText("Other note");
	await other.mouse.down({ clickCount: 2 });
	await other.mouse.up({ clickCount: 2 });
	await expect(remove).toBeEnabled();
	await remove.press("Space");
	await expect(remove).toHaveCount(0);
	await expect(field).toHaveValue("The next draft");
	assert.ok(!daemon.calls.some((c) => c.method === "thread/queue/add"));
	await d.close();
});

test("both windows keep the rejected Remove warning through the next draft save", async (t) => {
	const { d, win, field, daemon, later, end } = await busyConversation(t);
	await later("About to leave");
	await win.keyboard.press("Control+Shift+n");
	const other = await secondWindow(d);
	await other.locator("#page-1").click();
	await other.locator(".session-open").click();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	// Hold the editor lane until Core claims the message for the idle worker.
	await win.evaluate((rig) => {
		const gate = Promise.withResolvers();
		window.release = gate.resolve;
		window.rigWriting.for(rig).enqueue(() => gate.promise);
	}, db.prepare("SELECT rig FROM conversations").get().rig);
	const remove = other.locator(".outgoing .remove-queued");
	await remove.click();
	await expect(remove).toBeDisabled();
	daemon.add = (p, reply) =>
		reply({ queuedSubmission: { ...p, id: "already-sent" } });
	end();
	await expect
		.poll(() => db.prepare("SELECT client FROM team_mail").get().client)
		.not.toBeNull();
	await win.evaluate(() => window.release());
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("already left Rig");
	await field.fill("The next draft");
	await expect
		.poll(() => db.prepare("SELECT text FROM draft").get()?.text)
		.toBe("The next draft");
	for (const w of [win, other])
		await expect(w.locator(".write-box")).toContainText("already left Rig");
	await d.close();
});

test("Resume reopens a usage-limited chat with waiting words", async (t) => {
	const { d, win, daemon, later, end } = await busyConversation(t);
	await later("After the limit");
	const resume = win.getByRole("button", { name: "Resume", exact: true });
	end({ status: "failed", error: { codexErrorInfo: "usageLimitExceeded" } });
	await expect(resume).toBeEnabled();
	await expect(win.locator(".write-box")).toContainText("1 message waits");
	const adds = () =>
		daemon.calls.filter((c) => c.method === "thread/queue/add");
	assert.equal(adds().length, 0);
	daemon.start = (p, reply) => {
		const thread = daemon.threads.get(p.threadId);
		const next = assignmentTurn(p.clientUserMessageId, p.input[0].text);
		thread.turns.push(next);
		reply({ turn: next });
		daemon.changed(thread);
	};
	daemon.add = (p, reply) =>
		reply({ queuedSubmission: { ...p, id: "after-limit" } });
	await resume.click();
	await expect.poll(() => adds().length).toBe(1);
	assert.equal(adds()[0].params.input[0].text, "After the limit");
	await d.close();
	assert.equal(adds().length, 1);
});

test("only Send anyway retries a full generated batch and preserves the next draft", async (t) => {
	const { d, daemon, later, end, field } = await busyConversation(t);
	const first = "a".repeat(32768),
		last = "b".repeat(32768);
	await later(first);
	await later(last);
	await field.fill("New text");
	const tries = [];
	daemon.add = (p, reply, drop) => {
		tries.push(p);
		if (tries.length === 1) return drop();
		reply({ queuedSubmission: { ...p, id: "accepted" } });
	};
	end();
	await expect.poll(() => tries.length).toBe(1);
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const again = await d.launch();
	await again.locator(".db-name a").first().click();
	const next = again.getByRole("textbox", { name: "Message" });
	await expect(next).toHaveValue("New text");
	await again.getByRole("button", { name: "Send again" }).click();
	assert.equal(tries.length, 1);
	await again.getByRole("button", { name: "Send anyway" }).click();
	await expect.poll(() => tries.length).toBe(2);
	assert.notEqual(tries[0].clientUserMessageId, tries[1].clientUserMessageId);
	assert.deepEqual(tries[0].input, tries[1].input);
	assert.ok(
		tries[1].input[0].text.includes(first) &&
			tries[1].input[0].text.endsWith(last),
	);
	await expect(next).toHaveValue("New text");
	await d.close();
	assert.equal(tries.length, 2);
});

test("deferred words survive a Core and window restart and pass Pause wakes at idle", async (t) => {
	const {
		d,
		win: initial,
		daemon,
		start,
		later,
		end,
	} = await busyConversation(t);
	let win = initial;
	const button = (name) => win.getByRole("button", { name, exact: true });
	const text = "  Keep the trace.\nTry one change. ✓\n";
	const pending = () => win.locator(".read-message .remove-queued");
	await later(text);
	const field = () => win.getByRole("textbox", { name: "Message" });
	await field().fill("A new draft");
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	start();
	win = await d.launch();
	await expect(button("Resume wakes")).toBeVisible();
	await win.locator(".db-name a").first().click();
	await expect(field()).toHaveValue("A new draft");
	await expect(pending()).toBeVisible();
	await expect(win.locator(".outgoing")).toContainText(
		"Goes when it has time, while Rig is open",
	);
	const added = () =>
		daemon.calls.filter((c) => c.method === "thread/queue/add");
	assert.equal(added().length, 0);
	daemon.add = (params, reply) =>
		reply({ queuedSubmission: { ...params, id: "accepted" } });
	end();
	await expect.poll(() => added().length).toBe(1);
	await expect(
		win.getByText("Goes when it has time, while Rig is open"),
	).toHaveCount(0);
	await expect(win.locator(".outgoing")).toContainText("Queued");
	await expect(pending()).toBeVisible();
	await expect(field()).toHaveValue("A new draft");
	await d.close();
	assert.equal(added().length, 1);
	assert.deepEqual(added()[0].params.input, [{ type: "text", text }]);
});

test("Core refuses an unsaved deferred message without clearing the editor or calling Codex", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	await d.create();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	db.exec(
		"CREATE TRIGGER reject_claim BEFORE INSERT ON team_mail BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	const field = win.getByRole("textbox", { name: "Message" });
	await field.fill("save first");
	await button("When it has time").click();
	await button("Send").click();
	await expect(win.locator(".composer")).toContainText("Not sent");
	await expect(field).toHaveValue("save first");
	await d.close();
	assert.equal(db.prepare("SELECT text FROM draft").get().text, "save first");
	assert.ok(!daemon.calls.some((c) => c.method === "thread/queue/add"));
});

async function dispatchFixture(t) {
	const home = mkdtempSync(join(tmpdir(), "r"));
	const profile = join(home, "profile");
	const database = join(profile, "pages.sqlite");
	mkdirSync(profile);
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const daemon = await sharedDaemon(t, home);
	fixtureRequest(home, database, { op: "create", token: "page" });
	let pid;
	function invoke(args, source, write) {
		return new Promise((ok, reject) => {
			const env = { HOME: home };
			if (source)
				Object.assign(env, {
					CODEX_SESSION_ID: source.id,
					CODEX_THREAD_ID: source.id,
				});
			const child = execFile(
				resolve("target/debug/rig"),
				["conversation", ...args],
				{ env, cwd: source?.cwd, timeout: 8000 },
				(error, out) => {
					if (!out) return reject(error ?? new Error("Missing CLI output"));
					ok({ code: error?.code ?? 0, ...JSON.parse(out) });
				},
			);
			pid = child.pid;
			// Rejected arguments can close stdin before the test writes the body.
			child.stdin.on("error", (e) => {
				if (e.code !== "EPIPE") reject(e);
			});
			if (write) write(child.stdin);
			else child.stdin.end(args[0] === "send" ? "hello" : undefined);
		});
	}
	const create = (key = crypto.randomUUID()) =>
		invoke([
			"create",
			"--profile",
			profile,
			"--page",
			"1",
			"--request-id",
			key,
		]);
	function inspect(fn) {
		const db = fixtureDatabase(database);
		try {
			return fn(db);
		} finally {
			db.close();
		}
	}
	return {
		home,
		profile,
		database,
		daemon,
		invoke,
		get pid() {
			return pid;
		},
		create,
		inspect,
	};
}

test("CLI releases storage before a stalled provider read online and offline", async (t) => {
	const d = await dispatchFixture(t);
	const { daemon, profile, database, home, invoke } = d;
	const a = await d.create(),
		b = await d.create();
	const source = daemon.threads.get(a.threadId);
	source.status.type = "active";
	const core = coreFixture(t, d);
	for (const online of [false, true]) {
		if (online) await core.startCore();
		else await stopTrial(profile);
		chmodSync(database, 0o400);
		const { stdout } = await promisify(execFile)(
			resolve("target/debug/rig"),
			["whoami"],
			{
				cwd: source.cwd,
				env: {
					HOME: home,
					CODEX_THREAD_ID: source.id,
					CODEX_SESSION_ID: source.id,
				},
				timeout: 5000,
			},
		);
		const identity = JSON.parse(stdout);
		assert.equal(identity.id, a.id);
		let release;
		daemon.onMetadata = (thread, send) => {
			if (thread.id !== source.id) return false;
			release = () => send({ thread });
			return true;
		};
		const first = invoke(["read", a.id, "--profile", profile]);
		await expect.poll(() => typeof release).toBe("function");
		try {
			if (!online) execFileSync("flock", ["-n", profile, "true"]);
			assert.equal(
				(await invoke(["status", b.id, "--profile", profile])).code,
				0,
			);
			assert.equal(
				(await invoke(["list", "--profile", profile])).conversations.length,
				2,
			);
			chmodSync(database, 0o600);
			const title = online ? "online" : "offline";
			assert.equal(
				fixtureRequest(home, database, {
					op: "save",
					page: { id: 1, title, body: "editing" },
				}).title,
				title,
			);
			assert.equal(
				core.db.prepare("SELECT title FROM pages WHERE id=1").get().title,
				title,
			);
		} finally {
			release();
		}
		assert.equal((await first).code, 0);
		daemon.onMetadata = undefined;
	}
});

test("lost binding receipt stops dispatch, buffered binding survives Core exit", async (t) => {
	const d = await dispatchFixture(t);
	const worker = await d.create();
	const core = coreFixture(t, d);
	await core.startCore();
	const sent = () =>
		d.daemon.calls.some((c) => c.method === "thread/queue/add");
	let result;
	await core.cut(
		"binding",
		() => {
			result = d.invoke([
				"send",
				worker.id,
				"--profile",
				d.profile,
				"--client-id",
				crypto.randomUUID(),
			]);
		},
		() => !sent(),
	);
	assert.equal((await result).code, 1);
	assert.equal(sent(), false);
	assert.equal(
		core.db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		0,
	);
	await core.startCore();
	await core.buffered(
		"binding",
		() => {
			result = d.invoke(["status", worker.id, "--profile", d.profile]);
		},
		() => d.pid,
	);
	assert.equal((await result).code, 0);
	core.noReplay();
});

test("CLI creates once per request with zero or multiple initial links", async (t) => {
	const { home, database, profile, daemon, invoke, inspect } =
		await dispatchFixture(t);
	fixtureRequest(home, database, { op: "create", token: "second" });
	const create = (id, ...args) =>
		invoke(["create", "--profile", profile, ...args, "--request-id", id]);
	const a = crypto.randomUUID(),
		b = crypto.randomUUID();
	const empty = await create(a);
	assert.equal(empty.code, 0);
	assert.deepEqual(empty.nodes, []);
	assert.ok(!("page" in empty));
	assert.deepEqual(await create(a), empty);
	assert.equal((await create(b, "--node", "1", "--node", "3")).code, 1);
	assert.ok(!existsSync(join(profile, "conversations", b)));
	const both = await create(b, "--node", "2", "--node", "1", "--node", "2");
	assert.equal(both.code, 0);
	assert.deepEqual(both.nodes, [1, 2]);
	assert.ok(!("page" in both));
	assert.deepEqual(await create(b, "--page", "1", "--node", "2"), both);
	for (const key of [a, b]) {
		const conflict = await create(key, "--node", "1");
		assert.equal(conflict.code, 1);
		assert.match(conflict.error, /different set of pages/);
	}
	assert.deepEqual(
		inspect((db) =>
			db
				.prepare("SELECT node FROM links WHERE rig=? ORDER BY node")
				.all(b)
				.map((r) => r.node),
		),
		[1, 2],
	);
	for (const { id, threadId } of [empty, both])
		assert.equal(
			daemon.threads.get(threadId).cwd,
			join(profile, "conversations", id),
		);
	assert.equal(daemon.threads.size, 2);
});

test("CLI checks creation input before preparing or replaying a launch", async (t) => {
	const { daemon, profile, invoke, inspect } = await dispatchFixture(t);
	const key = "aaaaaaaa-1111-2222-3333-444444444444";
	const create = (id, name) =>
		invoke([
			"create",
			"--profile",
			profile,
			"--page",
			"1",
			"--request-id",
			id,
			"--name",
			name,
		]);
	const label = `${"界".repeat(93)}  é`;
	for (const bad of [" ", "\ta", "b\u2028", "a\u2066", `${label}x`])
		assert.equal((await create(key, bad)).code, 1);
	assert.equal((await create(key.toUpperCase(), "Valid")).code, 1);
	assert.equal(daemon.calls.length, 0);
	assert.ok(!existsSync(join(profile, "conversations")));
	const first = await create(key, `\u3000${label}\u00a0`);
	assert.equal(first.code, 0);
	const calls = daemon.calls.length;
	assert.equal((await create(key, "a\nb")).code, 1);
	assert.equal(daemon.calls.length, calls);
	assert.deepEqual(await create(key, "Changed"), first);
	assert.equal(
		inspect(
			(db) => db.prepare("SELECT name FROM conversation_names").get().name,
		),
		label,
	);
});

test("a missing imported workspace allows receipt replay but refuses new terminal mail", async (t) => {
	const d = await dispatchFixture(t);
	const worker = await d.create();
	const cwd = join(d.home, "external");
	mkdirSync(cwd);
	d.inspect((db) => {
		db.prepare("INSERT INTO codex_imports VALUES(?)").run(worker.id);
		db.prepare("UPDATE conversations SET cwd=? WHERE rig=?").run(
			cwd,
			worker.id,
		);
		db.exec("UPDATE team_control SET paused=1");
	});
	const send = (client) =>
		d.invoke([
			"send",
			worker.id,
			"--profile",
			d.profile,
			"--client-id",
			client,
		]);
	const key = crypto.randomUUID();
	const receipt = await send(key);
	assert.equal(receipt.accepted, true, JSON.stringify(receipt));
	renameSync(cwd, join(d.home, "archived"));
	assert.deepEqual(await send(key), receipt);
	const refused = await send(crypto.randomUUID());
	assert.equal(refused.code, 1);
	assert.match(refused.error, /working directory/i);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		1,
	);
});

async function activePair(t, { idle = false } = {}) {
	const d = await dispatchFixture(t);
	const first = await d.create();
	const second = await d.create();
	const [actor, worker] = [first, second].map(({ threadId }) => {
		const thread = d.daemon.threads.get(threadId);
		if (idle && threadId === second.threadId) return thread;
		thread.turns = [
			{
				...assignmentTurn(crypto.randomUUID(), "Working"),
				id: "01951395-4217-7000-8000-0123456789ab",
				status: "inProgress",
				completedAt: null,
			},
		];
		thread.status = { type: "active", activeFlags: [] };
		return thread;
	});
	const core = coreFixture(t, d);
	await core.startCore();
	const latest = () =>
		d.inspect(
			(db) =>
				db.prepare("SELECT turn FROM see WHERE rig=?").get(first.id)?.turn,
		);
	await expect.poll(latest).toBe(actor.turns[0].id);
	return { d, actor, worker, latest, core };
}

async function nextTurn(d, actor, latest) {
	// This new turn began after the old caller made its request.
	const time = Date.now().toString(16).padStart(12, "0");
	const id = `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-000000000001`;
	actor.turns = [
		{ ...actor.turns[0], status: "interrupted", completedAt: 16 },
		{ ...actor.turns[0], id },
	];
	d.daemon.changed(actor);
	await expect.poll(latest).toBe(id);
}

test("a send held on stdin cannot speak for a successor turn", async (t) => {
	const { d, actor, latest } = await activePair(t);
	const args = [
		"send",
		"user",
		"--why",
		"Ready",
		"--request-id",
		crypto.randomUUID(),
		"--profile",
		d.profile,
	];
	let input;
	const pending = d.invoke(args, actor, (stream) => {
		input = stream;
		stream.write("hello");
	});
	// The command is asleep reading the rest of its input, before any RPC.
	await expect
		.poll(() => readFileSync(`/proc/${d.pid}/status`, "utf8"))
		.toMatch(/^State:\s+S/m);
	await nextTurn(d, actor, latest);
	input.end();
	const result = await pending;
	assert.equal(result.code, 1, JSON.stringify(result));
	assert.match(result.error, /original running Codex turn/);
	assert.deepEqual(await d.invoke(args, actor), result);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		0,
	);
});

test("a stale read delayed at the daemon leaves the next turn's mail unread", async (t) => {
	const { d, actor, worker, latest } = await activePair(t);
	const profile = ["--profile", d.profile];
	d.daemon.holdStatus = true;
	const stale = d.invoke(["read", ...profile], actor);
	await expect.poll(() => !!d.daemon.status).toBe(true);
	d.daemon.holdStatus = false;
	await nextTurn(d, actor, latest);
	const note = await d.invoke(
		[
			"send",
			"1",
			"--why",
			"Ready",
			"--request-id",
			crypto.randomUUID(),
			...profile,
		],
		worker,
	);
	assert.equal(note.delivery, "waiting", JSON.stringify(note));
	d.daemon.status();
	assert.equal((await stale).code, 1);
	const fresh = () => d.invoke(["read", ...profile], actor);
	assert.equal((await fresh()).notice.messages[0].requestId, note.requestId);
	assert.equal((await fresh()).notice, undefined);
});

test("waiting during a worker refresh sleeps on the observation and replays one decision", async (t) => {
	const { d, actor, worker } = await activePair(t);
	const { daemon } = d;
	daemon.holdSee = true;
	daemon.changed(worker);
	await expect.poll(() => !!daemon.releaseSee).toBe(true);
	const args = [
		"wait",
		"2",
		"--request-id",
		crypto.randomUUID(),
		"--profile",
		d.profile,
	];
	const reads = () =>
		daemon.calls.filter(
			(c) =>
				c.method === "thread/turns/list" &&
				!c.observer &&
				c.params.threadId === actor.id,
		).length;
	const before = reads();
	const waiting = d.invoke(args, actor);
	await expect.poll(reads).toBeGreaterThan(before);
	daemon.holdSee = false;
	daemon.releaseSee();
	const answer = await waiting;
	assert.equal(answer.waiting, true, JSON.stringify(answer));
	assert.deepEqual(await d.invoke(args, actor), answer);
});

for (const restart of [false, true])
	test(`a read assignment ahead of the listener settles after ${restart ? "a revert and restart" : "the fresh observation"}`, async (t) => {
		const { d, actor, worker, core } = await activePair(t, { idle: true });
		const profile = ["--profile", d.profile];
		const { daemon } = d;
		let issue;
		daemon.add = (p, reply) => {
			issue = () => reply({ queuedSubmission: { ...p, id: "started" } });
			// The matching item appears after the listener read an empty worker.
			daemon.beforeItems = () => {
				daemon.holdSee = true;
				worker.turns = [assignmentTurn(p.clientUserMessageId, p.input[0].text)];
			};
		};
		const sent = await d.invoke(
			[
				"send",
				"2",
				"--request-id",
				crypto.randomUUID(),
				"--why",
				"Assignment",
				...profile,
			],
			actor,
		);
		assert.equal(sent.delivery, "waiting");
		await expect.poll(() => !!issue).toBe(true);
		const wait = await d.invoke(["wait", "2", ...profile], actor);
		assert.equal(wait.waiting, true);
		issue();
		const { db } = core;
		const status = () =>
			db.prepare("SELECT delivery FROM mail_status").get().delivery;
		await expect.poll(status).toBe("queued");
		daemon.changed(worker);
		await expect.poll(status).toBe("read");
		const notice = () =>
			db.prepare("SELECT notice FROM team_wait WHERE caller=1").get()?.notice;
		await expect.poll(() => !!daemon.releaseSee).toBe(true);
		assert.equal(notice(), null);
		daemon.holdSee = false;
		daemon.beforeItems = undefined;
		if (restart) {
			await core.stopCore();
			worker.turns = [];
			await core.startCore();
			await expect
				.poll(notice)
				.toContain("No worker can make further progress");
		} else {
			daemon.releaseSee();
			await expect.poll(notice).not.toBeNull();
			const news = await d.invoke(["read", ...profile], actor);
			assert.equal(news.notice.results[0].subject, 2, JSON.stringify(news));
		}
		assert.equal(status(), "read");
		assert.equal(
			daemon.calls.filter((c) => c.method === "thread/queue/add").length,
			1,
		);
	});

test("an uncertain assignment ends the wait and a later exact match updates the receipt once", async (t) => {
	const { d, actor, worker } = await activePair(t, { idle: true });
	const profile = ["--profile", d.profile];
	let lose;
	const attempts = [];
	d.daemon.add = (p, _, drop) => {
		attempts.push(p);
		lose = drop;
	};
	const note = await d.invoke(
		[
			"send",
			"2",
			"--request-id",
			crypto.randomUUID(),
			"--why",
			"Get started",
			...profile,
		],
		actor,
	);
	assert.equal(note.delivery, "waiting");
	await expect.poll(() => !!lose).toBe(true);
	const wait = await d.invoke(["wait", "2", ...profile], actor);
	assert.equal(wait.waiting, true);
	lose();
	await expect
		.poll(() =>
			d.inspect(
				(db) =>
					db.prepare("SELECT notice FROM team_wait WHERE caller=1").get()
						?.notice,
			),
		)
		.toContain("No worker can make further progress");
	const read = () => d.invoke(["read", ...profile], actor);
	const news = await read();
	assert.equal(news.sent[0].delivery, "unknown");
	assert.match(news.notice.reason, /No worker/);
	const p = attempts[0];
	worker.turns = [assignmentTurn(p.clientUserMessageId, p.input[0].text)];
	d.daemon.changed(worker);
	await expect.poll(async () => (await read()).sent[0].delivery).toBe("read");
	assert.equal(attempts.length, 1);
});

test("an attributed send needs a live caller and a reason, then replays the original destination", async (t) => {
	const d = await dispatchFixture(t);
	const a = await d.create(),
		b = await d.create();
	const actor = d.daemon.threads.get(a.threadId);
	const task = {
		...assignmentTurn(crypto.randomUUID(), "Check both sizes"),
		id: "01951395-4217-7000-8000-0123456789ab",
		status: "inProgress",
		completedAt: null,
	};
	actor.turns = [task];
	actor.status = { type: "active", activeFlags: [] };
	const service = coreFixture(t, d);
	await service.startCore();
	const key = crypto.randomUUID();
	const post = ["send", "user", "--request-id", key, "--profile", d.profile];
	const args = [...post, "--why", "Choose a size"];
	assert.equal((await d.invoke(args)).code, 1);
	assert.equal((await d.invoke(post, actor)).code, 1);
	assert.equal(
		(await d.invoke([...post, "--why", "Not\none line"], actor)).code,
		1,
	);
	const shell = await d.invoke(
		["send", b.id, "--profile", d.profile, "--client-id", crypto.randomUUID()],
		actor,
	);
	assert.equal(shell.code, 1);
	assert.match(shell.error, /--why/);
	const first = await d.invoke(args, actor);
	assert.deepEqual(first, {
		code: 0,
		accepted: true,
		recipient: "user",
		requestId: key,
		delivery: "waiting",
	});
	const news = await d.invoke(["read", "--profile", d.profile], actor);
	assert.equal(news.sent[0].requestId, key);
	assert.equal(news.sent[0].delivery, "waiting");
	assert.equal(
		(await d.invoke([...post, "--why", "Other purpose"], actor)).code,
		1,
	);
	actor.turns = [{ ...task, status: "completed", completedAt: 15 }];
	actor.status = { type: "idle" };
	d.daemon.changed(actor);
	assert.deepEqual(await d.invoke(args, actor), first);
	const fresh = args.map((s) => (s === key ? crypto.randomUUID() : s));
	assert.equal((await d.invoke(fresh, actor)).code, 1);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		1,
	);
	assert.ok(!d.daemon.calls.some((c) => c.method === "thread/queue/add"));
});

test("terminal mail replays the original receipt and refuses a changed target, reason or body", async (t) => {
	const d = await dispatchFixture(t);
	const a = await d.create(),
		b = await d.create();
	const client = crypto.randomUUID();
	const send = (id, ...extra) =>
		d.invoke([
			"send",
			id,
			"--profile",
			d.profile,
			"--client-id",
			client,
			...extra,
		]);
	const adds = [];
	d.daemon.add = (params, reply) => {
		adds.push(params);
		reply({ queuedSubmission: { ...params, id: "first" } });
	};
	await coreFixture(t, d).startCore();
	const [first, second] = await Promise.all([send(a.id), send(a.id, "hello")]);
	assert.equal(first.delivery, "waiting", JSON.stringify(first));
	assert.equal(first.accepted, true);
	assert.equal(first.clientId, client);
	assert.deepEqual(second, first);
	await expect.poll(() => adds.length).toBe(1);
	assert.match(adds[0].input[0].text, /^From Terminal · .+Z\nhello\nRig · /);
	assert.deepEqual(await send("rig:conversation/1"), first);
	assert.equal((await send(b.id)).code, 1);
	assert.equal((await send("1", "other")).code, 1);
	assert.equal((await send("1", "--why", "other")).code, 1);
	assert.equal((await send("1", "--request-id", crypto.randomUUID())).code, 1);
	assert.equal(adds.length, 1);
	assert.equal(
		d.inspect(
			(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
		),
		1,
	);
});

test("a lost terminal acceptance can be checked and replayed after a Core kill", async (t) => {
	const { d, actor, core } = await activePair(t);
	const clientId = crypto.randomUUID();
	const args = ["send", "1", "--client-id", clientId, "--profile", d.profile];
	let receipt;
	await core.cut(
		"deliver",
		() => {
			receipt = d.invoke(args);
		},
		() =>
			!!core.db
				.prepare("SELECT 1 FROM mail_waiting WHERE request=?")
				.get(clientId),
	);
	const lost = await receipt;
	assert.equal(lost.code, 2, JSON.stringify(lost));
	assert.equal(lost.clientId, clientId);
	await core.startCore();
	const status = () => d.invoke(["status", "1", "--profile", d.profile]);
	assert.deepEqual((await status()).terminalMessages, [
		{ clientId, delivery: "waiting" },
	]);
	const original = await d.invoke(args);
	assert.equal(original.reason, "busy");
	const additions = [];
	d.daemon.add = (params, reply) => {
		additions.push(params);
		reply({ queuedSubmission: { ...params, id: "saved" } });
		actor.turns.push(
			assignmentTurn(params.clientUserMessageId, params.input[0].text),
		);
		d.daemon.changed(actor);
	};
	actor.status = { type: "idle" };
	actor.turns[0].status = "completed";
	actor.turns[0].completedAt = 12;
	d.daemon.changed(actor);
	await expect
		.poll(async () => (await status()).terminalMessages)
		.toEqual([{ clientId, delivery: "read" }]);
	assert.deepEqual(await d.invoke(args), original);
	assert.equal(additions.length, 1);
});

for (const rights of [0, 0o400])
	test(`terminal mail requires write access (${rights})`, async (t) => {
		const d = await dispatchFixture(t);
		const worker = await d.create();
		chmodSync(d.database, rights);
		try {
			const result = await d.invoke([
				"send",
				worker.id,
				"--profile",
				d.profile,
				"--client-id",
				crypto.randomUUID(),
			]);
			assert.equal(result.code, 1, JSON.stringify(result));
		} finally {
			chmodSync(d.database, 0o600);
		}
		assert.equal(
			d.inspect(
				(db) => db.prepare("SELECT count(*) AS n FROM team_mail").get().n,
			),
			0,
		);
	});

test("Terminal appears in the chat and obeys Pause wakes alongside personal words", async (t) => {
	const { d, win, daemon, later, end } = await busyConversation(t);
	const { stdout } = await promisify(execFile)(
		resolve("target/debug/rig"),
		[
			"conversation",
			"send",
			"1",
			"--profile",
			d.profile,
			"--client-id",
			crypto.randomUUID(),
			"Look at the time range",
			"--why",
			"Check the trace",
		],
		{ env: { HOME: d.home }, timeout: 5000 },
	);
	assert.equal(JSON.parse(stdout).reason, "wakes are paused");
	const note = win
		.locator(".read-message")
		.filter({ hasText: "Look at the time range" });
	await expect(note.locator(".read-by")).toHaveText("Terminal");
	await expect(note.locator("strong")).toHaveText("Check the trace");
	await expect(note.locator("button")).toHaveCount(0);
	await later("My own message");
	await d.shot("terminal-waiting");
	const submitted = [];
	daemon.add = (p, reply) => {
		submitted.push(p.input[0].text);
		reply({ queuedSubmission: { ...p, id: "personal" } });
	};
	end();
	await expect.poll(() => submitted).toEqual(["My own message"]);
	await expect(note).toBeVisible();
	await d.close();
});

test("historical delegations still open the right conversation and keep its draft", async (t) => {
	const { home, database, launch, create, resize, shot, close } = desktop(t);
	await sharedDaemon(t, home);
	let win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	for (let i = 1; i <= 3; i++) {
		if (i <= 2) await create();
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const db = nameConversations(database, "Reviewer");
	t.after(() => db.close());
	const [other, lead, worker] = db
		.prepare("SELECT rig FROM conversations ORDER BY number")
		.all()
		.map((r) => r.rig);
	const sessions = () => win.locator(".session-open");
	const links = () => win.locator(".delegations");
	const link = db.prepare(
		"INSERT INTO delegations(coordinator,worker,client) VALUES(?,?,?)",
	);
	const client = crypto.randomUUID();
	link.run(lead, worker, client);
	link.run(lead, other, crypto.randomUUID());
	await sessions().first().click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await close();
	win = await reopenTab(await launch(), 1);
	await expect(sessions().first()).toHaveAttribute("aria-expanded", "true");
	await expect(links()).toContainText("Delegated to");
	await expect(links()).toContainText(client);
	await shot("delegation");
	await links().getByRole("button", { name: "#3 · Reviewer" }).click();
	await expect(win.locator(".chat-bar")).toContainText("#3");
	await expect(links()).toContainText("Delegated from");
	await resize(560, 360);
	await expect(links().locator("code")).toBeInViewport({ ratio: 1 });
	await shot("delegation-narrow");
	await links().getByRole("button", { name: "#2 · Reviewer" }).click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await resize(1260, 840);
	await links().getByRole("button", { name: "#1 · Reviewer" }).click();
	await expect(button("All conversations")).toHaveAttribute(
		"aria-current",
		"true",
	);
	await expect(sessions()).toHaveCount(3);
	await expect(win.locator(".chat-bar")).toContainText("#1");
	const draft = "For the first worker only.";
	await win.locator(".composer textarea").fill(draft);
	await shot("all-conversations");
	await close();
	win = await launch();
	await win.getByRole("button", { name: "All conversations" }).click();
	await expect(win.locator(".chat-bar")).toContainText("#1");
	await expect(win.locator(".composer textarea")).toHaveValue(draft);
	await win.locator("#page-2").click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await expect(win.locator(".composer textarea")).toHaveValue("");
	await button("Back").click();
	await expect(win.locator(".composer textarea")).toHaveValue(draft);
	await win.locator("#page-1").press("Delete");
	await confirmDelete(win);
	await win.locator("#page-2").click();
	await links().getByRole("button", { name: "#1 · Reviewer" }).click();
	await expect(win.locator(".chat-bar")).toContainText("#1");
	await expect(win.locator(".composer textarea")).toHaveValue(draft);
	await close();
});

test("Usage reads only the selected Codex snapshot and clears stale totals", async (t) => {
	const { home, launch, create, resize, shot, close } = desktop(t);
	const daemon = await sharedDaemon(t, home);
	const win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	for (let i = 1; i <= 2; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const [a, b] = [...daemon.threads.values()];
	const report = `${JSON.stringify({
		type: "event_msg",
		payload: {
			type: "token_count",
			info: {
				total_token_usage: {
					input_tokens: 100,
					cached_input_tokens: 0,
					output_tokens: 20,
					reasoning_output_tokens: 5,
					total_tokens: 120,
				},
				last_token_usage: { total_tokens: 3 },
			},
		},
	})}\n`;
	const data =
		report.repeat(2) +
		'{"type":"response_item","payload":{"text":"private sentinel"}}\n';
	writeFileSync(a.path, data);
	await resize(560, 360);
	const actions = button("Conversation actions");
	const dialog = win.getByRole("dialog");
	await actions.first().click();
	const start = daemon.calls.length;
	await button("Usage").click();
	await expect(dialog.locator("dd")).toHaveText(["100", "0", "20", "5", "120"]);
	await expect(dialog).toContainText("Latest saved Codex snapshot");
	await expect(dialog).not.toContainText("private sentinel");
	await shot("usage");
	assert.equal(readFileSync(a.path, "utf8"), data);
	const calls = daemon.calls
		.slice(start)
		.filter((c) => !c.observer && c.method.startsWith("thread/"));
	assert.deepEqual(
		calls.map((c) => [c.method, c.params.threadId, c.params.includeTurns]),
		Array(2).fill(["thread/read", a.id, false]),
	);
	let reads = 0;
	daemon.onMetadata = () => {
		if (++reads === 2) {
			renameSync(a.path, `${a.path}.old`);
			writeFileSync(a.path, data);
		}
	};
	await button("Usage").click();
	await expect(dialog).toContainText("Token usage unavailable");
	await expect(dialog.locator("dd")).toHaveCount(0);
	let release;
	daemon.onMetadata = (thread, send) => {
		if (thread.id !== a.id) return false;
		release = () => send({ thread });
		return true;
	};
	await button("Usage").click();
	await expect.poll(() => typeof release).toBe("function");
	await win.keyboard.press("Escape");
	await actions.last().click();
	daemon.onMetadata = undefined;
	release();
	writeFileSync(b.path, report.slice(0, -1));
	await button("Usage").click();
	await expect(dialog).toContainText("Token usage unavailable");
	writeFileSync(b.path, report.replace(',"reasoning_output_tokens":5', ""));
	await button("Usage").click();
	await expect(dialog.locator("dd")).toHaveText([
		"100",
		"0",
		"20",
		"Unavailable",
		"120",
	]);
	await close();
});

test("conversation actions keep the current draft and dismiss on a save failure", async (t) => {
	const { home, database, launch, create, close, title } = desktop(t);
	const daemon = await sharedDaemon(t, home);
	let win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	await title().fill("Authentication");
	for (let i = 1; i <= 4; i++) {
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	await close();
	const db = nameConversations(database, "Review");
	win = await reopenTab(await launch(), 0);
	t.after(() => db.close());
	const threads = [...daemon.threads.values()];
	const sessions = win.locator(".session-open");
	await expect(sessions.getByText("Review")).toHaveCount(4);
	const calls = () => daemon.calls.filter((c) => !c.observer);
	const dialog = win.getByRole("dialog");
	await sessions.first().click({ button: "right" });
	await expect(dialog).toBeVisible();
	await expect(button("Saved watches")).toHaveCount(0);
	await button("Close actions").click();
	await sessions.first().click({ button: "right" });
	await button("Read in Rig").click();
	await expect(win.locator(".chat-bar")).toContainText("#1");
	await expect(win.locator(".history")).toContainText("No messages yet");
	const draft = win.getByRole("textbox", { name: "Message" });
	await draft.fill("Keep draft");
	daemon.fault = "id";
	await sessions.nth(1).press("Shift+F10");
	await button("Open in Herdr ↗").click();
	await expect(win.locator(".conversation-notice")).toContainText("#2");
	assert.equal(
		calls()
			.filter((c) => c.method === "thread/read")
			.at(-1).params.threadId,
		threads[1].id,
	);
	await expect(draft).toHaveValue("Keep draft");
	await button("Close conversation").click();
	await expect(win.locator("footer").getByRole("status")).toHaveText("Saved");
	db.exec("BEGIN IMMEDIATE");
	await title().fill("Blocked");
	await button("Conversation actions").first().click();
	await expect(dialog).toBeVisible();
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(dialog).toHaveCount(0);
	db.exec("ROLLBACK");
	await button("Retry").click();
	await expect(win.getByRole("status")).toHaveText("Saved");
	await expect(dialog).toHaveCount(0);
	await close();
});

test("All and page panels never sample activity directly", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	for (let i = 1; i <= 5; i++) {
		if (i === 1 || i === 5) await d.create();
		await seedChat(win, "codex");
		await expect(
			win
				.getByRole("group", { name: `Codex #${i}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const ids = [...daemon.threads.keys()];
	daemon.threads.get(ids[4]).status.type = "active";
	await win.locator("#page-1").press("Delete");
	await confirmDelete(win);
	await click("Conversations");
	await click("All conversations");
	await expect(win.locator(".session-open")).toHaveCount(5);
	await expect(win.locator(".activity")).toHaveCount(0);
	await expect(win.locator('.past-badge[title="Not checked"]')).toHaveCount(5);
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await win.locator("#page-1").click();
	await expect(win.locator(".activity")).toHaveText(
		Array(4).fill("Not checked"),
	);
	assert.equal(await win.evaluate(() => "activity" in window.pages), false);
	await d.close();
});

test("All conversations starts and imports without creating a page", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await click("All conversations");
	await click("+ New");
	await click("New Codex");
	const cancelled = await plannedFolder(win, d.profile);
	await click("Cancel");
	assert.ok(!existsSync(cancelled));
	await click("+ New");
	await click("New Codex");
	const cwd = await plannedFolder(win, d.profile);
	await click("Start Codex");
	const rows = win.locator(".session-open");
	await expect(rows.first()).toContainText("No node");
	const [thread] = daemon.threads.values();
	assert.equal(thread.cwd, cwd);

	const id = crypto.randomUUID();
	const path = thread.path.replace(thread.id, id);
	writeFileSync(path, "{}");
	daemon.threads.set(id, {
		...thread,
		id,
		sessionId: id,
		path,
		cwd: d.home,
		name: "Prior work",
	});
	await click("+ New");
	await click("Link existing Codex");
	await win.getByText("Prior work", { exact: true }).click();
	await expect(rows).toHaveCount(2);
	await expect(rows.last()).toContainText("No node");
	await expect(rows.locator(".activity")).toHaveCount(0);
	await d.shot("no-node");
	const db = fixtureDatabase(d.database);
	try {
		assert.equal(db.prepare("SELECT count(*) AS n FROM pages").get().n, 0);
		assert.equal(db.prepare("SELECT count(*) AS n FROM links").get().n, 0);
		assert.equal(
			db.prepare("SELECT cwd FROM conversations WHERE session=?").get(id).cwd,
			d.home,
		);
	} finally {
		db.close();
	}
	await d.close();
});

test("All conversations includes put-away rows and shows each live chat once", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Rendering", "", null],
		[2, "b", "Frame budget", "", null],
		[3, "c", "Completed", "", null, 3, 1],
	]);
	const add = db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
	);
	const link = db.prepare("INSERT INTO links(rig,node) VALUES(?,?)");
	for (let n = 0; n < 85; n++) {
		const key = crypto.randomUUID();
		add.run(key, crypto.randomUUID());
		for (const id of n === 0 ? [1, 2] : n === 1 ? [] : [3]) link.run(key, id);
	}
	const win = await d.launch();
	const rows = win.locator(".session-open");
	for (const id of [1, 2]) {
		await win.locator(`#page-${id}`).click();
		await expect(rows).toHaveCount(1);
		await expect(rows.first().locator("bdi")).toHaveText("#1");
		await expect(rows.first()).toHaveAccessibleName(/^Codex #1\b/);
	}
	await win.getByRole("button", { name: "Conversations", exact: true }).click();
	await win.getByRole("button", { name: "All conversations" }).click();
	await expect(rows).toHaveCount(85);
	await expect(rows.first()).toContainText("Rendering · Frame budget");
	await expect(rows.nth(1)).toContainText("No node");
	await d.shot("put-away");
	await expect(rows).toHaveCount(85);
	await expect(rows.last()).toContainText("Put away");
	await win.locator("#page-1").click();
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await win.locator("#page-3").click();
	await expect(rows).toHaveCount(4);
	await win.locator(".more-here").click();
	await expect(rows).toHaveCount(83);
	await d.close();
});

test("journal links survive restart and deletion of the source node", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "one", "Source", "", null],
		[2, "two", "Plan", "Notes", null],
		[3, "three", "Plan", "", null],
	]);
	const rig = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
	const threadId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
	const send = (request) =>
		JSON.parse(
			execFileSync(resolve("target/debug/rig-core"), ["bridge", d.database], {
				env: { HOME: d.home },
				input: `${JSON.stringify({ id: 1, ...request })}\n`,
			}),
		).value;
	db.prepare(
		"INSERT INTO conversations(rig,cwd,account,root,session,provider) VALUES(?,'nodes/1','Local',?,?,'codex')",
	).run(rig, join(d.home, ".codex"), threadId);
	db.prepare("INSERT INTO links(rig,node) VALUES(?,1)").run(rig);
	const attempt = crypto.randomUUID();
	const owner = socketServer().listen(`\0rig-review-${attempt}`);
	t.after(() => owner.close());
	await once(owner, "listening");
	const { version } = send({ op: "journalAuto", action: "status", rig });
	assert.deepEqual(
		send({
			op: "journalAuto",
			action: "claim",
			rig,
			version,
			expected: 0,
			manual: true,
			attempt,
		}),
		{ attempt },
	);
	assert.equal(
		send({
			op: "journalCommit",
			attempt,
			rig,
			threadId,
			expected: 0,
			from: 0,
			to: 2,
			firstTurnId: "a",
			lastTurnId: "b",
			fingerprint: "fixture",
			body: "Both tabs share a lock.",
		}).published,
		2,
	);
	let win = await d.launch();
	await d.rows().first().click();
	const button = (name) => win.getByRole("button", { name, exact: true });
	const page = (id) => win.locator(`#page-${id}`);
	await win.locator(".session-open").click();
	await button("Journal").click();
	await button("Link pages…").click();
	for (const n of [2, 3]) {
		const checkbox = win.getByRole("checkbox", { name: `Plan #${n}` });
		await checkbox.click();
		await expect(checkbox).toBeChecked();
	}
	await button("Done").click();
	await expect(button("Pages · 2")).toBeVisible();
	await d.title().fill("Renamed");
	await d.saved();
	await page(2).click();
	await d.close();
	win = await reopenTab(await d.launch(), 1);
	const links = () => button("Journal links · 1");
	await links().click();
	await expect(win.getByRole("dialog")).toContainText("Codex #1");
	await expect(win.getByRole("dialog")).toContainText(
		"Both tabs share a lock.",
	);
	await button("Turns 1–2").click();
	await expect(win.getByRole("dialog")).toContainText(
		"Exact source unavailable",
	);
	await button("Done").click();
	await expect(d.body()).toHaveText("Notes");
	await page(1).press("Delete");
	await confirmDelete(win);
	await expect(page(1)).toHaveCount(0);
	await links().click();
	await expect(win.getByRole("dialog")).toContainText(
		"Both tabs share a lock.",
	);
	await button("Done").click();
	await win.getByRole("button", { name: /Undo deletion/ }).click();
	await page(2).click();
	await links().click();
	await button("Unlink").click();
	await expect(win.getByRole("dialog")).toContainText("No linked entries");
	await button("Done").click();
	await page(3).click();
	await links().click();
	await expect(win.getByRole("dialog")).toContainText(
		"Both tabs share a lock.",
	);
	await d.close();
});

function coreFixture(t, d) {
	const db = fixtureDatabase(d.database);
	let service;
	const args = ["--profile", d.profile];
	const env = { HOME: d.home };
	const preload = receiptGate(d.home);
	const gate = preload.CUT_RECEIPT;
	async function startCore() {
		await stopTrial(d.profile);
		service = spawn(resolve("target/debug/rig-core"), ["serve", ...args], {
			env: { ...env, ...preload },
		});
		await expect
			.poll(() => {
				const result = spawnSync(
					"target/debug/rig",
					["core", "status", ...args],
					{ env, encoding: "utf8", timeout: 1000 },
				);
				return result.status === 0 && JSON.parse(result.stdout).pid;
			})
			.toBe(service.pid);
	}
	async function stopCore(signal = "SIGKILL") {
		const exited = once(service, "exit");
		service.kill(signal);
		const status = await exited;
		assert.deepEqual(status, signal === "SIGTERM" ? [0, null] : [null, signal]);
		service = undefined;
	}
	t.after(async () => {
		if (service?.exitCode === null && !service.signalCode) await stopCore();
		if (db.isTransaction) db.exec("ROLLBACK");
		db.close();
	});
	// Hold a reader so the writer can journal the change but cannot commit.
	// Sleeping background threads say nothing about a particular write.
	async function blocked(action) {
		db.exec("BEGIN; SELECT id FROM pages LIMIT 1");
		const journal = `${d.database}-journal`;
		assert.ok(!existsSync(journal));
		await action();
		await expect.poll(() => existsSync(journal)).toBe(true);
	}
	function arm(kind) {
		// Window frames carry a saved or changed receipt. The one-shot
		// conversation protocol uses its operation name.
		const status =
			kind === "save"
				? "saved"
				: ["delete", "restore", "move"].includes(kind)
					? "changed"
					: undefined;
		writeFileSync(gate, status ? `"status":"${status}"` : `"kind":"${kind}"`);
	}
	async function holdReceipt(kind, action) {
		arm(kind);
		await action();
		await stopped(service.pid);

		assert.equal(existsSync(gate), false);
	}

	async function cut(kind, action, committed) {
		await holdReceipt(kind, action);
		// A frozen background writer can still hold the database lock.
		await stopCore();
		assert.equal(committed(), true);
	}
	async function buffered(kind, action, receiver, whileStopped) {
		await holdReceipt(kind, action);
		const pid = receiver();
		process.kill(pid, "SIGSTOP");
		try {
			await stopped(pid);
			service.kill("SIGCONT");
			await stopCore("SIGTERM");
			await startCore();
			whileStopped?.();
			arm(kind);
		} finally {
			process.kill(pid, "SIGCONT");
		}
	}
	function noReplay() {
		assert.equal(existsSync(gate), true, "replacement received another write");
		rmSync(gate);
	}
	return {
		db,
		startCore,
		stopCore,
		blocked,
		cut,
		holdReceipt,
		buffered,
		noReplay,
		signal: (signal) => service.kill(signal),
	};
}

for (const kind of ["bind", "rows"])
	test(`desktop keeps the launch after losing the ${kind} receipt`, async (t) => {
		const d = desktop(t);
		const daemon = await sharedDaemon(t, d.home);
		const win = await d.launch();
		const click = (name) =>
			win.getByRole("button", { name, exact: true }).click();
		await d.create();
		await seedChat(win, "codex");
		const original = win.getByRole("group", { name: "Codex #1" });
		await expect(original).toBeVisible();
		const { db, startCore, cut } = coreFixture(t, d);
		await startCore();
		await click("All conversations");
		await click("+ New");
		await click("New Codex");
		const saved = () =>
			db.prepare("SELECT session FROM conversations WHERE number=2").get();
		await cut(
			kind,
			() => click("Start Codex"),
			() => !!saved()?.session,
		);
		const notice = win.locator(".conversation-notice");
		if (kind === "bind") {
			await expect(notice).toContainText(`Session ${saved().session} started`);
			await expect(notice).toContainText("could not confirm saving");
		} else {
			await expect(notice).toContainText("Conversation added");
			await expect(notice).toContainText("could not refresh");
		}
		await expect(original).toBeVisible();
		await d.shot(`lost-${kind}`);
		await startCore();
		await click("Refresh list");
		await expect(notice).toHaveCount(0);
		await expect(win.getByRole("group", { name: "Codex #2" })).toBeVisible();
		assert.equal(
			daemon.calls.filter((c) => c.method === "thread/start").length,
			2,
		);
		await d.close();
	});

test("CLI and desktop share launch authority across Core replacement", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	mkdirSync(d.profile);
	fixtureRequest(d.home, d.database, { op: "create", token: "page" });
	const { db, startCore, stopCore, cut, buffered, noReplay } = coreFixture(
		t,
		d,
	);
	const env = { HOME: d.home };
	function invoke(bin, args, input) {
		let child;
		const result = new Promise((resolve, reject) => {
			child = execFile(
				`target/debug/${bin}`,
				args,
				{ env, timeout: 12000 },
				(error, stdout) => {
					if (!stdout) return reject(error ?? new Error("missing reply"));
					resolve({ code: error?.code ?? 0, ...JSON.parse(stdout) });
				},
			);
			child.stdin.end(input);
		});
		return { pid: child.pid, result };
	}
	const cli = (key) =>
		invoke("rig", [
			"conversation",
			"create",
			"--profile",
			d.profile,
			"--page",
			"1",
			"--request-id",
			key,
			"--name",
			"Worker",
		]);
	const bridge = (request) =>
		invoke(
			"rig-core",
			["bridge", d.database],
			JSON.stringify({ id: 1, op: "conversation", page: 1, request }),
		).result.then((r) => r.value);
	const preview = async () =>
		(await bridge({ action: "preview", provider: "codex" })).preview;
	const starts = () =>
		daemon.calls.filter((c) => c.method === "thread/start").length;
	const saved = (key) =>
		db.prepare("SELECT session FROM conversations WHERE rig=?").get(key);
	await startCore();
	const first = await preview();
	let release;
	daemon.onMetadata = (thread, send) => {
		release = () => send({ thread });
		return true;
	};
	const winner = cli(first.key);
	await expect.poll(() => typeof release).toBe("function");
	assert.equal(saved(first.key).session, null);
	await stopCore();
	await startCore();
	const start = (preview) => bridge({ action: "start", preview });
	assert.match((await start(first)).message, /pending/);
	assert.equal((await cli(crypto.randomUUID()).result).code, 1);
	assert.equal(starts(), 1);
	daemon.onMetadata = undefined;
	await cut("bind", release, () => saved(first.key).session !== null);
	const lostBind = await winner.result;
	assert.equal(lostBind.code, 2);
	assert.equal(lostBind.id, first.key);
	assert.equal(lostBind.threadId, saved(first.key).session);
	assert.equal(lostBind.creation, "started");
	assert.equal(lostBind.binding, "unconfirmed");
	assert.match(lostBind.message, /could not confirm saving/);
	await startCore();
	const receipt = await cli(first.key).result;
	assert.equal(receipt.code, 0);
	assert.equal(saved(first.key).session, receipt.threadId);
	assert.equal((await start(first)).message, "");
	assert.equal(starts(), 1);
	for (const kind of ["reserve", "bind"]) {
		const key = crypto.randomUUID();
		let child;
		await buffered(
			kind,
			() => {
				child = cli(key);
			},
			() => child.pid,
		);
		const result = await child.result;
		assert.equal(result.code, 0);
		assert.equal(result.threadId, saved(key).session);
		noReplay();
	}
	assert.equal(starts(), 3);
	const second = await preview();
	const [desktopResult, concurrent] = await Promise.all([
		start(second),
		cli(second.key).result,
	]);
	assert.match(desktopResult.message, /^$|pending/);
	assert.ok([0, 2].includes(concurrent.code));
	const replay = await cli(second.key).result;
	assert.equal(replay.threadId, saved(second.key).session);
	assert.equal(starts(), 4);

	// Lose the committed reservation before the caller can accept its authority.
	const third = await preview();
	let lost;
	await cut(
		"reserve",
		() => {
			lost = cli(third.key);
		},
		() => saved(third.key)?.session === null,
	);
	const refusal = await lost.result;
	assert.equal(refusal.code, 1);
	assert.ok(refusal.error);
	await startCore();
	const pending = await cli(third.key).result;
	assert.equal(pending.code, 2);
	assert.equal(pending.creation, "uncertain");
	assert.equal(pending.id, third.key);
	assert.match((await start(third)).message, /pending/);
	assert.equal(starts(), 4);
	assert.equal(db.prepare("SELECT count(*) n FROM conversations").get().n, 5);
	const next = await preview();
	const stale = await bridge({
		action: "start",
		preview: next,
		acknowledged: [first.key],
	});
	assert.match(stale.message, /uncertain/);
	assert.equal(starts(), 4);
	const approved = await bridge({
		action: "start",
		preview: next,
		acknowledged: [third.key],
	});
	assert.equal(approved.message, "");
	assert.ok(approved.rows.some((row) => row.key === next.key && row.bound));
	assert.equal(starts(), 5);
	const id = crypto.randomUUID();
	const root = join(d.home, ".codex");
	const path = join(
		root,
		"sessions",
		`rollout-2026-01-02T03-04-05-${id}.jsonl`,
	);
	writeFileSync(path, "{}");
	daemon.threads.set(id, {
		id,
		sessionId: id,
		cwd: d.home,
		path,
		ephemeral: false,
		turns: [],
		status: { type: "idle" },
		name: "Imported",
	});
	const link = { action: "link", selection: { id, root, cwd: d.home } };
	let linking;
	await cut(
		"rows",
		() => {
			linking = bridge(link);
		},
		() => !!db.prepare("SELECT rig FROM conversations WHERE session=?").get(id),
	);
	const imported = await linking;
	assert.match(imported.message, /Conversation linked/);
	assert.match(imported.message, /could not refresh/);
	assert.equal(imported.rows, undefined);
	await startCore();
	assert.match((await bridge(link)).message, /linked/);
	const rows = (await bridge(link)).rows;
	assert.equal(rows.length, 7);
	assert.equal(rows.at(-1).imported, true);
	assert.equal(rows.at(-1).name, "Imported");
	assert.equal(starts(), 5);
});

test("page writes follow Core across interruption and lost receipts", {
	timeout: 45000,
}, async (t) => {
	const d = desktop(t);
	let win = await d.launch();
	await d.create();
	await d.title().fill("Atlas");
	await d.saved();
	const editor = d.electronPid();
	const core = coreFixture(t, d);
	const { db, startCore, stopCore, signal } = core;
	async function blocked(action) {
		await core.blocked(action);
		assert.equal(d.electronPid(), editor);
	}
	const row = (id) => win.locator(`#page-${id}`);
	const title = () =>
		db.prepare("SELECT title FROM pages WHERE id=2").get().title;
	await startCore();
	await d.saved();
	await d.create();
	await d.title().fill("Notes");
	await d.saved();
	await d.create();
	await expect(row(3)).toBeVisible();
	await row(3).press("Delete");
	await confirmDelete(win);
	await expect(d.rows()).toHaveCount(2);
	await row(2).click();
	await expect(d.title()).toBeEditable();
	await blocked(() => d.title().fill("Interrupted"));
	await stopCore();
	db.exec("ROLLBACK");
	await expect(win.getByRole("status")).toContainText("Not saved yet");
	await d.requestClose();
	await expect(d.title()).toHaveValue("Interrupted");
	assert.equal(title(), "Notes");
	await startCore();
	await d.saved();
	// Queue a newer revision while the first cannot commit.
	await blocked(() => d.title().fill("Older"));
	await d.title().fill("Newer");
	await row(1).click();
	db.exec("ROLLBACK");
	await d.saved();
	assert.equal(title(), "Newer");
	await expect(d.title()).toHaveValue("Atlas");
	await row(2).click();

	db.exec(`CREATE TABLE changes(kind);
 CREATE TRIGGER saved AFTER UPDATE OF title,body ON pages BEGIN INSERT INTO changes VALUES('save'); END;
 CREATE TRIGGER moved AFTER UPDATE OF parent_id,position ON pages BEGIN INSERT INTO changes VALUES('move'); END;
 CREATE TRIGGER deleted AFTER UPDATE OF deleted ON pages BEGIN INSERT INTO changes VALUES('delete'); END;`);
	const count = (kind) =>
		db.prepare("SELECT count(*) n FROM changes WHERE kind=?").get(kind).n;

	await expect(d.title()).toBeEditable();
	await core.buffered("save", () => d.title().fill("Confirmed"), d.electronPid);
	assert.equal(title(), "Confirmed");
	await d.saved();
	assert.equal(d.electronPid(), editor);
	core.noReplay();
	assert.equal(count("save"), 1);
	async function loseReceipt(kind, action, committed) {
		await core.cut(kind, action, committed);
		assert.equal(d.electronPid(), editor);
		await expect(win.locator("footer")).toContainText(
			/reconnecting|refresh pages|confirm|save/i,
		);
		await startCore();
		await expect(win.locator("footer")).not.toContainText(/reconnecting/i);
		if (kind !== "save") {
			await expect(win.getByRole("navigation")).toHaveAttribute(
				"aria-busy",
				"false",
			);
			if (await win.getByText(/refresh pages/).count()) await d.retry();
			await win.getByRole("button", { name: "Dismiss", exact: true }).click();
		}
		await expect(win.getByRole("alert")).toHaveCount(0);
	}
	await loseReceipt(
		"save",
		() => d.title().fill("Recovered"),
		() => title() === "Recovered",
	);
	await d.saved();
	assert.equal(count("save"), 2);
	await loseReceipt(
		"move",
		() => row(2).press("Alt+ArrowRight"),
		() => count("move") === 1,
	);
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"false",
	);
	assert.equal(count("move"), 1);
	assert.equal(
		db.prepare("SELECT parent_id FROM pages WHERE id=2").get().parent_id,
		1,
	);
	await loseReceipt(
		"delete",
		async () => {
			await row(1).press("Delete");
			await confirmDelete(win);
		},
		() => count("delete") === 2,
	);
	assert.equal(count("delete"), 2);
	await expect(d.rows()).toHaveCount(0);
	await loseReceipt(
		"restore",
		() => win.getByRole("button", { name: /Undo deletion/ }).click(),
		() => count("delete") === 4,
	);
	assert.equal(count("delete"), 4);
	await expect(d.rows()).toHaveCount(2);
	await expect(
		win.getByRole("button", { name: /Undo deletion/ }),
	).toBeVisible();
	await row(2).click();
	await expect(d.title()).toHaveValue("Recovered");
	await d.shot("core-recovered");
	await blocked(d.requestClose);
	await stopCore();
	db.exec("ROLLBACK");
	await expect(win.getByRole("alert")).toContainText("layout");
	await startCore();
	// Core status precedes the window reconnect. Wait for the window before closing again.
	await expect(win.locator("footer")).not.toContainText(/reconnecting/i);
	await d.close();
	// A paused owner must block the initial list, never yield a local snapshot.
	signal("SIGSTOP");
	win = await d.launch(d.profile, undefined, undefined, false);
	await expect(win.getByRole("alert")).toContainText("open", {
		timeout: 10000,
	});
	signal("SIGCONT");
	await win.locator("#page-2").click();
	await expect(d.title()).toHaveValue("Recovered");
	await expect(d.rows()).toHaveText(["Atlas", "Recovered"]);
	await d.close();
	await stopCore("SIGTERM");
});

test("open tabs resume after two restarts with direction, tree and focus", async (t) => {
	const d = desktop(t);
	const lines = Array.from({ length: 160 }, (_, i) => `Paragraph ${i}`).join(
		"\n",
	);
	seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 60 }, (_, i) => [
			i + 1,
			`t${i}`,
			`Note ${i}`,
			lines,
			null,
		]),
	);
	let win = await d.launch();
	await d.rows().first().click();
	const scroll = () =>
		win.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await d.body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	await expect.poll(scroll).toBeGreaterThan(1000);
	await win.locator(".cm-scroller").evaluate((el) => {
		el.scrollTop = 1327;
	});
	// CodeMirror measures newly visible lines and adjusts its scroll anchor.
	await win.evaluate(
		() =>
			new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			),
	);
	const middle = await scroll();
	await d.rows().nth(1).click();
	await d.body().press("Control+Home");
	await win.keyboard.press("ArrowRight");
	await win
		.locator("nav")
		.first()
		.evaluate((el) => {
			el.scrollTop = 540;
		});
	for (let i = 0; i < 2; i++) {
		await d.close();
		win = await d.launch();
		await expect
			.poll(() =>
				win
					.locator("nav")
					.first()
					.evaluate((el) => el.scrollTop),
			)
			.toBe(540);
		await reopenTab(win, 1);
		await expect(d.body()).toBeFocused();
		await expect(d.rows().nth(1)).toBeInViewport({ ratio: 1 });
		await win
			.locator("nav")
			.first()
			.evaluate((el) => {
				el.scrollTop = 540;
			});
	}
	await win.keyboard.insertText("!");
	await expect(d.body().locator(".cm-line").first()).toHaveText("P!aragraph 0");
	await d.rows().first().click();
	await expect.poll(scroll).toBe(middle);
	await d.body().focus();
	await expect
		.poll(() => win.evaluate(() => window.getSelection().toString()))
		.toBe("Paragraph 159");
	await win.keyboard.press("Shift+ArrowRight");
	await expect
		.poll(() => win.evaluate(() => window.getSelection().toString()))
		.toBe("aragraph 159");
	await d.close();
});

test("hidden Codex replies survive close veto, storage retry and journal reopen", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	const reply = () => win.getByRole("textbox", { name: "Message" });
	await d.create();
	const { instance } = d.probe();
	const texts = ["  \n  ", `${"✓".repeat(23000)} \n`];
	for (const [index, text] of texts.entries()) {
		await seedChat(win, "codex");
		await win
			.getByRole("group", { name: `Codex #${index + 1}`, exact: true })
			.locator(".session-open")
			.click();
		if (text === texts[1]) chmodSync(d.profile, 0o500);
		await reply().fill(text);
	}
	await button("Journal").click();
	// An autosave can already be showing the error. Keep writes denied
	// until the close attempt itself has finished flushing both drafts.
	assert.equal(d.probe(instance).status, "veto");
	await expect(win.locator("footer").getByRole("alert")).toContainText(
		"save Codex reply",
	);
	chmodSync(d.profile, 0o700);
	await d.retry();
	await d.saved();
	await d.close();
	win = await reopenTab(await d.launch());
	await expect(button("Journal")).toHaveAttribute("aria-pressed", "true");
	await button("Chat").click();
	await expect(reply()).toHaveValue(texts[1]);
	await expect(button("Send")).toBeDisabled();
	await win.locator(".session-open").first().click();
	await expect(reply()).toHaveValue(texts[0]);
	await expect(button("Send")).toBeDisabled();
	await reply().fill("");
	await d.close();
	win = await reopenTab(await d.launch());
	await expect(reply()).toBeEditable();
	await expect(reply()).toHaveValue("");
	assert.equal(
		daemon.calls.filter((c) => c.method === "thread/queue/add").length,
		0,
	);
	await d.close();
});

test("Send starts one message while See is checking", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const draft = win.locator(".composer textarea");
	await draft.fill("Start here");
	const [thread] = daemon.threads.values();
	const current = () =>
		win.evaluate(
			async (id) =>
				(await window.pages.act(id, { kind: "read", client: null })).snapshot
					.current,
			thread.name.slice(4),
		);
	await expect.poll(current, { timeout: 15000 }).toBe(true);
	daemon.holdSee = true;
	daemon.changed(thread);
	await expect.poll(() => typeof daemon.releaseSee).toBe("function");
	await expect.poll(current).toBe(false);
	daemon.start = (params, reply) => {
		const turn = {
			id: crypto.randomUUID(),
			status: "completed",
			completedAt: 12,
			items: [
				{
					type: "userMessage",
					clientId: params.clientUserMessageId,
					content: params.input,
				},
			],
		};
		thread.turns.push(turn);
		reply({ turn });
	};
	await expect(button("Send")).toBeEnabled({ timeout: 1000 });
	await button("Send").click();
	await expect.poll(() => thread.turns.length, { timeout: 1500 }).toBe(1);
	assert.equal(await current(), false);
	daemon.holdSee = false;
	daemon.releaseSee();
	await expect(draft).toHaveValue("");
	await d.close();
	assert.equal(daemon.calls.filter((c) => c.method === "turn/start").length, 1);
	assert.deepEqual(thread.turns[0].items[0].content, [
		{ type: "text", text: "Start here" },
	]);
});

test("close refuses a racing send but saves its exact editable reply", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const text = "  pending ✓\n";
	await win.locator(".composer textarea").fill(text);
	await button("When it has time").click();
	await expect(button("Send")).toBeEnabled();
	await win.locator(".composer textarea").focus();
	// Main has closed admission, but the renderer hasn't received close yet.
	await d.evaluateHandle(({ BrowserWindow }) => {
		const contents = BrowserWindow.getAllWindows()[0].webContents;
		const send = contents.send.bind(contents);
		contents.send = (channel, ...args) => {
			if (channel !== "close") return send(channel, ...args);
			void contents
				.executeJavaScript(
					'document.querySelector(".composer .write-send").click()',
				)
				.then(() => send(channel, ...args));
		};
	});
	await d.close();
	win = await reopenTab(await d.launch());
	const reply = win.locator(".composer textarea");
	await expect(reply).toBeEditable();
	await expect(reply).toBeFocused();
	await expect(reply).toHaveValue(text);
	assert.equal(
		daemon.calls.filter((c) => c.method === "thread/queue/add").length,
		0,
	);
	await d.close();
});

test("close waits for a hidden Codex refusal", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	await expect(win.locator(".history")).toContainText("No messages yet");
	// Now still requires a provider response. Later is committed in Rig first.
	// Let the initial read finish before gating the send's metadata request.
	await win.locator(".composer textarea").fill("refused");
	await expect(button("Send")).toBeEnabled();
	let reject;
	daemon.onMetadata = (thread, send) => {
		if (reject) {
			thread.canAcceptDirectInput = false;
			return false;
		}
		reject = () => send({ thread: { ...thread, canAcceptDirectInput: false } });
		return true;
	};
	await button("Send").click();
	await expect.poll(() => typeof reject).toBe("function");
	await button("Close conversation").click();
	const closed = d.close();
	await expect(win.locator(".stage")).toHaveAttribute("inert", "");
	reject();
	await closed;
	daemon.onMetadata = undefined;
	win = await reopenTab(await d.launch());
	await expect(win.locator(".session-open")).toHaveAttribute(
		"aria-expanded",
		"false",
	);
	await win.locator(".session-open").click();
	await expect(win.locator(".composer textarea")).toBeEditable();
	await expect(win.locator(".composer textarea")).toHaveValue("refused");
	await d.close();
});

test("changed note resets a saved selection before editing", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "First", "long note", null]]);
	let win = await d.launch();
	await d.rows().first().click();
	await d.body().press("Control+End");
	await win.keyboard.press("Shift+Home");
	await d.close();
	fixtureRequest(d.home, d.database, {
		op: "save",
		page: { id: 1, title: "First", body: "New" },
	});
	win = await reopenTab(await d.launch());
	await expect(d.body()).toHaveText("New");
	await win.keyboard.insertText("!");
	await expect(d.body()).toHaveText("!New");
	await d.close();
});

// Hold a real renderer call at the last step before main can acknowledge it.
function delayedInvocation(t, call, channel = "release-held", kind) {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const preload = join(checkout, "desktop/preload.cjs");
	const original = readFileSync(preload, "utf8");
	assert.ok(original.includes(call));
	writeFileSync(
		preload,
		original.replace(
			call,
			`${kind ? `document.body.dataset.held || request.kind !== ${JSON.stringify(kind)} ? ${call} : ` : ""}new Promise(done => { document.body.dataset.held = "yes"; ipcRenderer.once("${channel}", () => done(${call})); })`,
		),
	);
	return desktop(t, join(checkout, "desktop/main.cjs"));
}
test("a dirty reply cannot show Saved before send preparation", async (t) => {
	const d = delayedInvocation(
		t,
		'ipcRenderer.invoke("act", id, request)',
		undefined,
		"send",
	);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const text = "first reply before debounce";
	const reply = win.locator(".composer textarea");
	await expect(reply).toBeEditable();
	await win.getByRole("button", { name: "When it has time" }).click();
	// Editing is available during catch-up. Wait for Send before making the
	// final edit and clicking in the same task, ahead of the draft debounce.
	await reply.fill("first");
	await expect(win.locator(".composer .write-send")).toBeEnabled();
	await reply.evaluate((el, value) => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		).set.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
		el.closest(".composer").querySelector(".write-send").click();
	}, text);
	await expect(win.locator("body")).toHaveAttribute("data-held", "yes");
	await expect(win.locator(".outgoing")).toContainText("Sending");
	await expect(win.locator("footer output")).toHaveText("Saving…", {
		timeout: 800,
	});
	assert.equal(
		daemon.calls.filter((x) => x.method === "thread/queue/add").length,
		0,
	);
	daemon.add = (params, reply) =>
		reply({ queuedSubmission: { ...params, id: "accepted" } });
	await d.evaluateHandle(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].webContents.send("release-held"),
	);
	await d.saved();
	await d.close();
});

test("a failed hidden reply stays accessible before retry", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	const open = win.locator(".session-open");
	await open.click();
	const reply = win.locator(".composer textarea");
	chmodSync(d.profile, 0o500);
	try {
		await reply.fill("do not hide this text");
		await button("Close conversation").click();
		await expect(win.locator("footer")).toContainText("save Codex reply");
		await d.requestClose();
		await expect(open).toBeEnabled({ timeout: 1200 });
		await open.click();
		await expect(reply).toHaveValue("do not hide this text");
		await reply.fill("copy or edit while offline");
		await expect(button("Link existing Codex")).toBeDisabled();
	} finally {
		chmodSync(d.profile, 0o700);
	}
	await d.retry();
	await d.saved();
	await d.close();
	const restored = await reopenTab(await d.launch());
	await expect(restored.locator(".composer textarea")).toHaveValue(
		"copy or edit while offline",
	);
	assert.equal(
		daemon.calls.filter((c) => c.method === "thread/queue/add").length,
		0,
	);
	await d.close();
});

test("close during initial list retains the previously saved view", async (t) => {
	const d = desktop(t);
	seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 60 }, (_, i) => [
			i + 1,
			`p${i}`,
			`Page ${i}`,
			"text",
			null,
		]),
	);
	let win = await d.launch();
	await d.rows().first().click();
	await d.title().focus();
	await win
		.locator("nav")
		.first()
		.evaluate((el) => {
			el.scrollTop = 500;
		});
	await d.close();
	const held = delayedInvocation(t, 'ipcRenderer.invoke("list")', "close");
	win = await held.launch(d.profile);
	await expect(win.locator("body")).toHaveAttribute("data-held", "yes");
	await held.close(false, true);
	const log = readFileSync(join(d.profile, "logs", "desktop.log"), "utf8");
	assert.deepEqual(
		log
			.trim()
			.split("\n")
			.slice(-2)
			.map((line) => JSON.parse(line).event),
		["start", "stop"],
	);
	win = await d.launch();
	await expect
		.poll(() =>
			win
				.locator("nav")
				.first()
				.evaluate((el) => el.scrollTop),
		)
		.toBe(500);
	await reopenTab(win);
	await expect(d.title()).toBeFocused({ timeout: 1200 });
	await d.close();
});

test("narrow restore focuses the visible Journal control", async (t) => {
	const d = desktop(t);
	await sharedDaemon(t, d.home);
	let win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	await d.resize(740, 640);
	await button("Journal").click();
	await d.close();
	win = await reopenTab(await d.launch(d.profile, undefined, [740, 640]));
	await expect(button("Journal")).toHaveAttribute("aria-pressed", "true");
	await expect(button("Journal")).toBeFocused({ timeout: 1200 });
	await d.resize(1100, 640);
	await d.body().focus();
	await d.close();
	win = await reopenTab(await d.launch(d.profile, undefined, [740, 640]));
	// The stacked editor remains visible, so its saved focus survives too.
	await expect(d.body()).toBeFocused();
	await expect(button("Journal")).toHaveAttribute("aria-pressed", "true");
	await d.close();
});

function externalChange(d, kind) {
	const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
	const result = fixtureRequest(d.home, d.database, {
		op: "change",
		treeVersion: tree.treeVersion,
		change:
			kind === "delete"
				? { kind, roots: [1], expected: [1] }
				: { kind, id: tree.undo },
	});
	assert.equal(result.status, "changed");
}

test("restoring the sole hidden tab selects its editor", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "A", "Before", null]]);
	const win = await d.launch();
	await d.rows().first().click();
	await expect(d.body()).toHaveText("Before");
	externalChange(d, "delete");
	await expect(win.getByText("No nodes", { exact: true })).toBeVisible();
	externalChange(d, "restore");
	await expect(win.getByRole("tab")).toBeVisible();
	await expect(d.body()).toHaveText("Before", { timeout: 1500 });
	await d.body().press("End");
	await win.keyboard.insertText("!");
	await d.saved();
	await d.create();
	await d.title().fill("Other");
	await d.saved();
	await d.body().focus();
	externalChange(d, "delete");
	await expect(d.rows()).toHaveCount(1);
	externalChange(d, "restore");
	await expect(d.rows()).toHaveCount(2);
	await expect(d.title()).toHaveValue("Other");
	await expect(d.body()).toBeFocused();
	await win.keyboard.press("Control+w");
	await win.keyboard.press("Control+w");
	await expect(
		win.getByRole("button", { name: "Conversations", exact: true }),
	).toHaveAttribute("aria-current", "true");
	await expect(win.getByRole("tab")).toHaveCount(0);
	externalChange(d, "delete");
	await expect(d.rows()).toHaveCount(1);
	externalChange(d, "restore");
	await expect(d.rows()).toHaveCount(2);
	await expect(
		win.getByRole("button", { name: "Conversations", exact: true }),
	).toHaveAttribute("aria-current", "true");
	await expect(win.getByRole("tab")).toHaveCount(0);
	await d.close();
});

test("deleted page keeps its failed reply available for copying", async (t) => {
	const d = delayedInvocation(
		t,
		'ipcRenderer.invoke("act", id, request)',
		undefined,
		"edit",
	);
	const daemon = await sharedDaemon(t, d.home);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").click();
	const text = "  Keep me ✓\n ";
	await win.locator(".composer textarea").fill(text);
	await expect(win.locator("body")).toHaveAttribute("data-held", "yes");
	externalChange(d, "delete");
	await expect(d.rows()).toHaveCount(0);
	const release = () =>
		d.evaluateHandle(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows()[0].webContents.send("release-held"),
		);
	chmodSync(d.profile, 0o500);
	try {
		await release();
		await expect(win.locator("footer")).toContainText("save Codex reply");
		await d.requestClose();
		await expect(button("Retry")).toBeEnabled();
		await button("Review replies").click({ timeout: 1500 });
		const copy = win.getByLabel("Reply for Codex #1");
		await expect(copy).toHaveValue(text);
		await copy.press("Control+a");
		assert.equal(
			await copy.evaluate((el) =>
				el.value.slice(el.selectionStart, el.selectionEnd),
			),
			text,
		);
		await win.keyboard.press("Escape");
	} finally {
		chmodSync(d.profile, 0o700);
	}
	await d.retry();
	await release();
	await expect(win.locator("footer [role=alert]")).toHaveCount(0);
	externalChange(d, "restore");
	await expect(win.locator(".composer textarea")).toHaveValue(text);
	assert.ok(!daemon.calls.some((c) => c.method === "thread/queue/add"));
	await d.close();
	const reopened = await reopenTab(await d.launch());
	await expect(reopened.locator(".composer textarea")).toHaveValue(text);
	await d.close();
});

for (const loss of ["desktop", "receipt", "receipt followed by deletion"])
	test(`interrupted copy commits exact text before losing ${loss}`, async (t) => {
		const checkout = desktopCheckout(t);
		symlinkSync(resolve("target"), join(checkout, "target"));
		const preload = join(checkout, "desktop/preload.cjs");
		writeFileSync(
			preload,
			readFileSync(preload, "utf8").replace(
				'ipcRenderer.invoke("create", request)',
				`ipcRenderer.invoke("create", request).then(value=>{
				if(document.body.dataset.lost)return value;
				document.body.dataset.lost="yes";
				if("${loss}"==="desktop")return new Promise(()=>{});
				throw Error("Receipt lost");
			})`,
			),
		);
		const d = desktop(t, join(checkout, "desktop/main.cjs"));
		const db = seedTree(t, d.profile, d.database, [
			[1, "a", "A", "Local ✓", null],
		]);
		let win = await d.launch();
		await d.rows().first().click();
		await d.title().fill("Mine");
		fixtureRequest(d.home, d.database, {
			op: "save",
			page: { id: 1, title: "Remote", body: "Remote" },
		});
		const keep = async () => {
			await win.getByRole("button", { name: /Review drafts/ }).click();
			await win.getByRole("button", { name: "Keep as new node" }).click();
		};
		await keep();
		await expect(win.locator("body")).toHaveAttribute("data-lost", "yes");
		const rows = () =>
			db
				.prepare("SELECT title,body FROM pages ORDER BY id")
				.all()
				.map((r) => [r.title, r.body]);
		const expected = [
			["Remote", "Remote"],
			["Mine", "Local ✓"],
		];
		if (loss === "desktop") {
			await d.crash();
			win = await d.launch();
			await d.rows().first().click();
			// The old draft remains visible until the user repeats Keep.
			await expect(d.rows()).toHaveText(["Mine", "Mine"]);
			await win.evaluate(() => {
				document.body.dataset.lost = "yes";
			});
			await keep();
			await expect(d.rows()).toHaveText(["Remote", "Mine"]);
			await d.rows().last().click();
			await expect(d.body()).toHaveText("Local ✓");
		} else {
			await expect(win.locator("footer")).toContainText(
				"confirm node creation",
			);
			assert.deepEqual(rows(), expected);
			if (loss === "receipt followed by deletion") {
				const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
				const removed = fixtureRequest(d.home, d.database, {
					op: "change",
					treeVersion: tree.treeVersion,
					change: { kind: "delete", roots: [2], expected: [2] },
				});
				assert.equal(removed.status, "changed");
				await keep();
				assert.deepEqual(rows(), expected);
				await win.getByRole("button", { name: /Review drafts/ }).click();
				await expect(win.getByText(/previous copy changed/)).toBeVisible();
				await win.getByRole("button", { name: "Keep as new node" }).click();
				expected.push(["Mine", "Local ✓"]);
			} else {
				await keep();
			}
			await expect(
				win.getByRole("button", { name: /Review drafts/ }),
			).toHaveCount(0);
		}
		await d.saved();
		assert.deepEqual(rows(), expected);
		await d.close();
	});

test("restored inactive CRLF positions use editor offsets", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "A", "long\n".repeat(100), null],
		[2, "b", "B", "", null],
	]);
	await d.launch();
	await d.rows().first().click();
	await d.body().press("Control+End");
	await d.rows().last().click();
	await d.close();
	let win = await reopenTab(await d.launch(), 1);
	await expect(d.title()).toHaveValue("B");
	const body = "x\r\ny";
	fixtureRequest(d.home, d.database, {
		op: "save",
		page: { id: 1, title: "Updated", body },
	});
	await expect(d.rows().first()).toHaveText("Updated");
	await d.rows().first().click();
	await d.body().focus();
	await d.body().press("Shift+ArrowLeft");
	await expect
		.poll(() => win.evaluate(() => getSelection().toString()))
		.toBe("y");
	await d.close();
	assert.equal(
		db.prepare("SELECT body FROM pages WHERE id=1").get().body,
		body,
	);
	win = await reopenTab(await d.launch());
	await d.body().focus();
	await expect
		.poll(() => win.evaluate(() => getSelection().toString()))
		.toBe("y");
	await win.keyboard.insertText("!");
	await d.saved();
	assert.equal(
		db.prepare("SELECT body FROM pages WHERE id=1").get().body,
		"x\n!",
	);
	await d.close();
});

for (const restart of [false, true]) {
	test(`Core returns after a two-page outage with${restart ? "" : "out"} window death`, async (t) => {
		const d = desktop(t);
		const db = seedTree(t, d.profile, d.database, [
			[1, "a", "Atlas", "", null],
			[2, "b", "Notes", "", null],
		]);
		const files = () =>
			readdirSync(d.profile)
				.filter((name) => name.startsWith(".draft-"))
				.sort();
		let win = await d.launch();
		await d.rows().first().click();
		await d.title().fill("Quick save");
		await d.saved();
		assert.deepEqual(files(), []);
		await stopTrial(d.profile, restart ? "SIGKILL" : "SIGTERM");
		await expect(win.locator("footer")).toContainText("Reconnecting");
		await d.title().fill("Local ✓ ");
		await d.body().click();
		await win.keyboard.insertText("first\n  line 2\n");
		await d.rows().nth(1).click();
		await d.title().fill("Second λ");
		await expect(win.locator("footer")).toContainText("Not saved yet");
		await expect.poll(files).toEqual([".draft-1.json", ".draft-2.json"]);
		for (const file of files())
			assert.equal(statSync(join(d.profile, file)).mode & 0o777, 0o600);
		assert.equal(
			db.prepare("SELECT title FROM pages WHERE id=1").get().title,
			"Quick save",
		);
		await d.requestClose();
		await expect(d.title()).toBeEditable();
		await d.shot("reconnecting");
		if (restart) {
			await d.crash();
			win = await d.launch(d.profile, undefined, undefined, false);
			await expect(win.getByText("Opening nodes…")).toBeVisible();
			await expect(win.locator("footer")).not.toContainText("Saved");
		}
		trial(d.profile, d.home);
		if (restart) await d.rows().nth(1).click();
		await d.saved();
		assert.deepEqual(
			db
				.prepare("SELECT title,body FROM pages ORDER BY id")
				.all()
				.map(({ title, body }) => [title, body]),
			[
				["Local ✓ ", "first\n  line 2\n"],
				["Second λ", ""],
			],
		);
		await expect.poll(files).toEqual([]);
		await d.close();
	});
}

test("a close veto leaves pending edits visible while Core is down", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [[1, "a", "Saved", "", null]]);
	const win = await d.launch(d.profile, undefined, [560, 360]);
	await d.rows().first().click();
	await d.saved();
	await stopTrial(d.profile, "SIGTERM");
	const footer = win.locator("footer");
	await expect(footer).toContainText("Reconnecting");
	await expect(win.locator("#new-page")).toBeDisabled();
	await d.requestClose();
	await expect(footer.getByRole("alert")).toContainText("layout");
	await d.title().fill("Later");
	await expect(footer).toContainText("Not saved yet");
	await expect(footer.getByRole("button", { name: "Retry" })).toBeVisible();
	await d.shot("offline-layout");
	trial(d.profile, d.home);
	await expect
		.poll(() => db.prepare("SELECT title FROM pages").get().title)
		.toBe("Later");
	await d.retry();
	await d.saved();
	await d.close();
});

test("checkout owner follows a killed window and a rapid reopen preserves edits", async (t) => {
	const d = desktop(t, "desktop/dev.cjs");
	const open = () => d.launch(d.profile, undefined, undefined, false);
	await open();
	await d.create();
	await d.title().fill("First");
	await d.saved();
	const old = d.pid();
	assert.ok(old);
	// Hold the old owner until the next checkout window has started.
	process.kill(old, "SIGSTOP");
	try {
		await d.crash();
		await open();
	} finally {
		process.kill(old, "SIGCONT");
	}
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("First");
	assert.notEqual(d.pid(), old);
	await d.title().fill("Second");
	await d.close();
	await expect.poll(d.pid).toBeUndefined();

	// Status stops before the owner has drained and released its lock.
	execFileSync("flock", ["-w", "5", d.profile, "true"]);
	// A checkout alongside a separately started Core must leave it alone.
	await d.launch();
	await d.rows().first().click();
	const other = d.pid();
	assert.ok(other);
	await expect(d.title()).toHaveValue("Second");
	await d.close();
	assert.equal(d.pid(), other);
});

test("a newer draft survives losing both the earlier receipt and the window", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Initial", "Body ✓", null],
	]);
	const core = coreFixture(t, d);
	await core.startCore();
	await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("Initial");
	const stored = () =>
		db.prepare("SELECT title, revision FROM pages WHERE id=1").get();
	const initial = stored().revision;
	await core.holdReceipt("save", () => d.title().fill("First"));
	assert.equal(stored().title, "First");
	await d.title().fill("Latest λ ");
	const file = join(d.profile, ".draft-1.json");
	await expect
		.poll(() => existsSync(file) && JSON.parse(readFileSync(file)))
		.toMatchObject({
			submitted: { title: "First", body: "Body ✓" },
			latest: { id: 1, revision: initial, title: "Latest λ ", body: "Body ✓" },
		});
	await core.stopCore();
	await d.crash();
	await core.startCore();
	await d.launch();
	await d.rows().first().click();
	await d.saved();
	await expect(d.title()).toHaveValue("Latest λ ");
	assert.equal(stored().title, "Latest λ ");
	assert.equal(stored().revision, initial + 2);
	await expect.poll(() => existsSync(file)).toBe(false);
	await d.close();
});

test("a restored draft stays paused after deletion, crash and restore", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "Title", "", null]]);
	let win = await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toBeEditable();
	await stopTrial(d.profile);
	await d.title().fill("Local copy");
	await expect
		.poll(() => existsSync(join(d.profile, ".draft-1.json")))
		.toBe(true);
	externalChange(d, "delete");
	await expect(
		win.getByText("Review drafts", { exact: false }).first(),
	).toBeVisible();
	await expect
		.poll(
			() => JSON.parse(readFileSync(join(d.profile, ".draft-1.json"))).pause,
		)
		.toBe("review");
	await d.crash();
	externalChange(d, "restore");
	win = await d.launch();
	await d.rows().first().click();
	await expect(d.title()).toHaveValue("Local copy");
	await expect(win.locator("footer")).toContainText("Autosave paused");
	await d.requestClose();
	await expect(d.title()).toBeEditable();
	const persisted = JSON.parse(
		execFileSync("target/debug/rig", [
			"page",
			"read",
			"1",
			"--profile",
			d.profile,
		]),
	);
	assert.equal(persisted.title, "Title");
	await d.crash();
});

test("Page history compares saved text and refuses a displaced preview", async (t) => {
	const {
		launch,
		profile,
		home,
		create,
		title,
		body,
		resize,
		shot,
		close,
		saved,
	} = desktop(t);
	const win = await launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await create();
	await title().fill("North pier");
	await title().press("Enter");
	await win.keyboard.insertText(
		"## Ferry crossing\n\nMeet at the north pier at 09:15.\nBring the printed tickets.\n\n## Return\n\nTake the 17:30 boat home.",
	);
	await saved();
	const page = (args, input = "") =>
		JSON.parse(
			execFileSync(
				resolve("target/debug/rig"),
				["node", ...args, "--profile", profile],
				{ input, env: { HOME: home } },
			),
		);
	page(
		[
			"write",
			"1",
			"--revision",
			String(page(["read", "1"]).revision),
			"--title",
			"Saturday crossing",
			"--reason",
			"Use the summer timetable",
		],
		"## Ferry crossing\n\nMeet at the north pier at 09:45.\nBring the printed tickets.\n\n## Return\n\nTake the 18:00 boat home.",
	);
	await expect(title()).toHaveValue("Saturday crossing");
	await shot("page-wide");
	await button("History").click();
	const dialog = win.getByRole("dialog");
	await expect(dialog.locator(".addition")).toContainText([
		"North pier",
		"09:15",
		"17:30",
	]);
	await shot("history-wide");
	await resize(640, 610);
	await shot("history-narrow");
	page(["append", "1"], "\nKeep this change.");
	await expect(dialog).toContainText("page changed");
	await expect(button("Bring back")).toHaveCount(0);
	await dialog.getByRole("button", { name: "Close" }).click();
	await expect(body()).toContainText("Keep this change.");
	await shot("page-narrow");
	await button("History").click();
	await dialog.getByRole("button", { name: /You · Edited/ }).click();
	await button("Bring back").click();
	await expect(title()).toHaveValue("North pier");
	await body().press("Control+z");
	await expect(body()).toContainText("09:15");
	await button("History").click();
	await button("Bring back").click();
	await expect(body()).toContainText("Keep this change.");
	await close();
});

test("Page history credits a verified agent, links the page and refuses a failed check", async (t) => {
	const d = await dispatchFixture(t);
	fixtureRequest(d.home, d.database, { op: "create", token: "second" });
	const key = crypto.randomUUID();
	const launch = (...nodes) =>
		d.invoke([
			"create",
			"--profile",
			d.profile,
			...nodes.flatMap((node) => ["--node", String(node)]),
			"--request-id",
			key,
		]);
	const agent = await launch(1, 2);
	const thread = d.daemon.threads.get(agent.threadId);
	thread.status.type = "active";
	const publish = (reason) =>
		new Promise((resolve) => {
			const child = execFile(
				join(process.cwd(), "target/debug/rig"),
				[
					"node",
					"create",
					"--profile",
					d.profile,
					...(reason ? ["--reason", reason] : []),
				],
				{
					cwd: thread.cwd,
					env: {
						HOME: d.home,
						CODEX_THREAD_ID: thread.id,
						CODEX_SESSION_ID: thread.id,
					},
					timeout: 10000,
				},
				(error, out) => resolve({ code: error?.code ?? 0, ...JSON.parse(out) }),
			);
			child.stdin.end("Tide tables");
		});
	assert.match((await publish()).error, /reason/);
	const ok = await publish("Publish tide times");
	assert.equal(ok.code, 0, JSON.stringify(ok));
	assert.equal(ok.id, 3);
	for (const targets of [[3], [1], [1, 2, 3]])
		assert.notEqual((await launch(...targets)).code, 0);
	const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
	execFileSync(
		resolve("target/debug/rig"),
		[
			"node",
			"delete",
			"1",
			"--tree-version",
			String(tree.treeVersion),
			"--profile",
			d.profile,
		],
		{ env: { HOME: d.home } },
	);
	const replay = await launch(2, 1);
	assert.equal(d.daemon.threads.size, 1);
	assert.equal(replay.threadId, agent.threadId, JSON.stringify(replay));
	thread.status.type = "idle";
	assert.match((await publish("Should fail")).error, /active/);
	d.inspect((db) => {
		assert.deepEqual(
			db
				.prepare("SELECT node FROM links WHERE rig=? ORDER BY node")
				.all(agent.id)
				.map((row) => row.node),
			[1, 2, 3],
		);
		assert.equal(db.prepare("SELECT count(*) AS n FROM pages").get().n, 3);
		assert.equal(
			db.prepare("SELECT author_rig FROM page_history WHERE page=3").get()
				.author_rig,
			agent.id,
		);
	});
});

test("Open Journal recovers an agent edit without a turn or change notice", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const preload = join(checkout, "desktop/preload.cjs");
	writeFileSync(
		preload,
		readFileSync(preload, "utf8").replace(
			'ipcRenderer.on("change",',
			'ipcRenderer.on("dropped-change",',
		),
	);
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	const daemon = await sharedDaemon(t, d.home);
	await d.launch();
	await d.create();
	await d.title().fill("Sailing times");
	await d.saved();
	const { stdout } = await promisify(execFile)(
		resolve("target/debug/rig"),
		[
			"conversation",
			"create",
			"--profile",
			d.profile,
			"--page",
			"1",
			"--request-id",
			crypto.randomUUID(),
		],
		{ env: { HOME: d.home }, timeout: 8000 },
	);
	const agent = JSON.parse(stdout);
	const thread = daemon.threads.get(agent.threadId);
	thread.status.type = "active";
	await d.close();
	const view = await reopenTab(await d.launch());
	await view.locator(".session-open").click();
	await view.getByRole("button", { name: "Journal", exact: true }).click();
	await expect(view.locator(".timeline")).toContainText("On Sailing times #1");
	const response = await new Promise((done) => {
		const child = execFile(
			resolve("target/debug/rig"),
			[
				"page",
				"append",
				"1",
				"--profile",
				d.profile,
				"--reason",
				"Check the harbour",
			],
			{
				cwd: thread.cwd,
				env: {
					HOME: d.home,
					CODEX_SESSION_ID: thread.id,
					CODEX_THREAD_ID: thread.id,
				},
				timeout: 8000,
			},
			(error, out) => done({ code: error?.code ?? 0, out }),
		);
		child.stdin.end("Meet at the pier.");
	});
	assert.equal(response.code, 0, response.out);
	await stopTrial(d.profile, "SIGKILL");
	await expect(view.locator("footer")).toContainText("Reconnecting");
	trial(d.profile, d.home);
	await expect(view.locator(".page-edit")).toHaveCount(1, { timeout: 8000 });
	await view
		.locator(".page-edit")
		.filter({ hasText: "Edited Sailing times #1 · Check the harbour" })
		.click();
	await expect(view.getByRole("dialog").locator(".addition")).toHaveText(
		"Meet at the pier.",
	);
	await view.keyboard.press("Escape");
	await d.close();
});

test("Page history keeps the draft on failed flush and rereads a lost Bring back receipt", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const preload = join(checkout, "desktop/preload.cjs");
	writeFileSync(
		preload,
		readFileSync(preload, "utf8")
			.replace(
				'ipcRenderer.invoke("save", page)',
				'document.body.dataset.reject ? Promise.resolve("rejected") : ipcRenderer.invoke("save",page)',
			)
			.replace(
				'ipcRenderer.invoke("pageHistory", command)',
				`ipcRenderer.invoke("pageHistory", command).then(result=>{
 if(command.Revert){document.body.dataset.calls=(Number(document.body.dataset.calls||0)+1).toString(); throw Error("Lost");}
 return result;
 })`,
			),
	);
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Original", "Original body", null],
	]);
	const win = await d.launch();
	await win.locator("#page-1").click();
	await win.evaluate(() => {
		document.body.dataset.reject = "yes";
	});
	await d.title().fill("My draft");
	const history = win.getByRole("button", { name: "History", exact: true });
	await history.click();
	const dialog = win.getByRole("dialog");
	await expect(dialog).toContainText("resolve any draft");
	await win.keyboard.press("Escape");
	await expect(d.title()).toHaveValue("My draft");
	await win.evaluate(() => {
		delete document.body.dataset.reject;
	});
	await d.retry();
	await d.saved();
	await history.click();
	await dialog.getByRole("button", { name: "Bring back" }).click();
	await expect(dialog).toContainText("Could not confirm");
	await expect(win.locator("body")).toHaveAttribute("data-calls", "1");
	await win.keyboard.press("Escape");
	await expect(d.title()).toHaveValue("Original");
	await d.title().fill("Typo fixed");
	await d.saved();
	assert.deepEqual(
		db
			.prepare(
				"SELECT operation FROM page_history WHERE page=1 ORDER BY revision",
			)
			.all()
			.map((r) => r.operation),
		["baseline", "edit", "revert", "edit"],
	);
	await d.close();
});

// Installed only in the disposable checkout's preload.
function inventedSee(context, initial) {
	const listeners = new Set();
	let release;
	const clicks = [],
		histories = [],
		reads = [];
	let state = initial,
		reply;
	const publish = (next) => {
		state = next;
		for (const dirty of listeners) dirty();
	};
	context.exposeInMainWorld("fixture", {
		publish,
		release: () => release(),
		answer: (result, next, hold) => {
			reply = {
				result,
				next,
				gate: hold
					? new Promise((resolve) => {
							release = resolve;
						})
					: undefined,
			};
		},
		log: () => ({ clicks, histories, reads }),
	});
	return {
		onDashboard: (callback) => {
			listeners.add(callback);
			return () => listeners.delete(callback);
		},
		dashboard: async () => {
			reads.push(listeners.size);
			return state;
		},
		pilotChange: async (request, accept) => {
			clicks.push({ request, accept });
			state = reply.next;
			return reply.result;
		},
		dashboardAction: async (click) => {
			clicks.push(click);
			await reply.gate;
			state = reply.next;
			return reply.result;
		},
		seeHistory: async (id) => {
			histories.push(id);
			return state.events;
		},
	};
}

async function seeDesktop(t, volume) {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	account(d.home);
	writeFileSync(
		join(d.home, ".local/bin/herdr-app"),
		`#!/bin/sh
case "$1 $2" in
"ls ") echo '{"spaces":[]}' ;;
"do space.new") echo "$3" >> "$HOME/creates"; echo '{"terminal":"t1"}' ;;
esac
`,
		{ mode: 0o700 },
	);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Coastal walks", "", null],
		[2, "b", "Archives", "", null, 2, 1],
		[3, "c", "Distances", "", 1],
	]);
	const add = db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
	);
	const link = db.prepare("INSERT INTO links(rig,node) VALUES(?,?)");
	const rows = [
		"Map the cliffs",
		"Find a walking route",
		"Check train times",
		"Verify the elevation",
		"Plan the return",
		"Compare sea views",
		"Check the tides",
		"Review the draft",
		"Trace the old path",
		"Find a picnic spot",
	].map((name, i) => {
		const id = String(i + 1);
		const working = i > 3;
		return {
			id,
			name,
			turn: "a",
			history: "7",
			agent: "codex",
			nodes: [[{ id: "1", name: "Coastal walks" }]],
			section: working ? "Working" : "Your turn",
			activity: working ? "Working" : i === 1 ? "Waiting" : "Finished",
			reason: working ? "Working" : i === 1 ? "Asks permission" : "Finished",
			questions: 0,
			watches: [],
			mail: [],
			since: Math.floor(Date.now() / 1000) - 310,
			watch: "current",
			action: working || i === 1 ? null : "Done",
			line: {
				kind: working ? "task" : "reply",
				text: working
					? "Compare the two paths along the coast."
					: "The route starts by the lighthouse.",
			},
		};
	});
	for (let n = 1; n <= 11; n++) {
		const key = crypto.randomUUID();
		add.run(key, crypto.randomUUID());
		link.run(key, n === 11 ? 2 : 1);
	}
	const away = { id: "11", action: "Undo", turn: "b", history: "8" };
	const initial = {
		rows,
		checked: 11,
		total: 11,
		failed: [],
		terminal: [],
		checkedIds: [...rows.map((r) => r.id), "11"],
		putAwayUndo: [away],
		events: [
			{
				history: "9",
				at: 1798000000,
				actor: "Rig",
				event: "Interrupted",
				turn: "b",
			},
			{
				history: "9",
				at: 1798000000,
				actor: "Rig",
				event: "Resumed",
				turn: "b",
				previous: "a",
			},
			{
				history: "7",
				at: 1797999000,
				actor: "Rig",
				event: "Interrupted",
				turn: "a",
			},
		],
	};
	if (volume) {
		db.prepare("UPDATE pages SET body=? WHERE id=1").run(
			"## Coastal walks\n\nCheck the tide before setting off.\n\n- [ ] Confirm the station entrance\n- [x] Find the lighthouse",
		);
		if (volume === "many") {
			const page = db.prepare(
				"INSERT INTO pages(id,token,title,parent_id,position) VALUES(?,?,?,?,?)",
			);
			for (let i = 4; i < 65; i++)
				page.run(
					i,
					String(i),
					[
						"Harbour",
						"Headland",
						"Footpath",
						"Island",
						"Lighthouse",
						"River mouth",
					][i % 6] +
						" " +
						i,
					i % 4 === 0 ? null : i - 1,
					i,
				);
			for (let i = 12; i <= 77; i++) {
				const key = crypto.randomUUID();
				add.run(key, crypto.randomUUID());
				const node = 4 + ((i - 12) % 60);
				link.run(key, node);
				const id = String(i);
				const path = db
					.prepare("SELECT title FROM pages WHERE id=?")
					.get(node).title;
				rows.push({
					...rows[i % 10],
					id,
					name: `${rows[i % 10].name} · ${path}`,
					nodes: [[{ id: String(node), name: path }]],
					since: rows[0].since - i * 270,
				});
				initial.checkedIds.push(id);
			}
			initial.total = initial.checked = 77;
		} else initial.rows = rows.slice(0, 3);
		for (const row of rows)
			db.prepare(
				"INSERT INTO conversation_names SELECT rig,? FROM conversations WHERE number=?",
			).run(row.name, row.id);
	}
	const preload = join(checkout, "desktop/preload.cjs");
	const marker = "onConnection: (connected) => {";
	writeFileSync(
		preload,
		readFileSync(preload, "utf8").replace(
			marker,
			"\n...(" +
				inventedSee.toString() +
				")(contextBridge," +
				JSON.stringify(initial) +
				")," +
				(volume
					? `talk:async (id,query)=>query.kind!=="page"?true:{running:null,before:null,revision:"1",users:[],turns:Array.from({length:25},(_,i)=>({id:String(i),items:[{id:String(i),atMs:null,kind:"message",from:i%2?"user":"agent",parts:[{kind:"text",text:i%2?"How far is the next crossing?":"The footbridge is "+(i+1)+" miles along the coastal path. Stay on the inland route at high tide."}]}]}))},`
					: "") +
				marker,
		),
	);
	const win = await d.launch(d.profile, undefined, [1440, 850]);
	const button = (name) => win.getByRole("button", { name, exact: true });
	const log = () => win.evaluate(() => window.fixture.log());
	const answer = (result, next) =>
		win.evaluate(([r, s]) => window.fixture.answer(r, s), [result, next]);
	const publish = (s) =>
		win.evaluate((next) => window.fixture.publish(next), s);
	await expect(button("Done Map the cliffs #1")).toBeVisible();
	return { d, win, button, log, answer, publish, initial, rows, away };
}

test("a team folds without hiding its count and wait links open the named worker", async (t) => {
	const { d, win, button, publish, initial, rows } = await seeDesktop(t);
	const team = rows.slice(0, 3).map((row, i) => ({
		...row,
		pilot: i ? String(i) : undefined,
		section: i ? "Member" : "Asleep",
		activity: i === 2 ? "Working" : "Asleep",
		reason: i === 2 ? "Working" : "Asleep",
		watches: i === 2 ? [] : [String(i + 2)],
		action: null,
	}));
	await publish({ ...initial, rows: team });
	await expect(win.locator(".db-index")).toHaveCount(0);
	await expect(button("All conversations")).toBeVisible();
	const chats = win.locator(".rail-chat");
	await expect(chats).toHaveCount(3);
	await button("Hide workers of Map the cliffs #1").click();
	await expect(chats).toHaveCount(1);
	await expect(button("Fill sidebar with Conversations")).toContainText("3");
	await button("Show workers of Map the cliffs #1").click();
	await expect(chats).toHaveCount(3);
	const link = win.locator('.db-row[data-id="1"] .wait-links a');
	await expect(link).toHaveText(team[1].name);
	await expect(link.locator(".db-badge")).toHaveAttribute(
		"data-activity",
		"Asleep",
	);
	await link.click();
	await expect(win.locator(".chat-bar")).toContainText("#2");
	await d.close();
});

test("a double click decides only one pilot change across two conversation rows", async (t) => {
	const { d, win, button, log, answer, publish, initial, rows } =
		await seeDesktop(t);
	const decisions = [];
	for (const accept of [true, false]) {
		const changes = rows.slice(2, 4).map((worker) => ({
			request: crypto.randomUUID(),
			worker,
			current: rows[0],
			proposed: rows[1],
			why: "Check the route.",
		}));
		await publish({ ...initial, pilotChanges: changes });
		const needs = win.locator(".db-toggle");
		await expect(needs).toHaveText("For you 6");
		await expect(win.locator(".rail-space em")).toHaveText("● 6");
		const action = button(accept ? "Change pilot" : "Keep pilot");
		await expect(action).toHaveCount(2);
		await answer("applied", { ...initial, pilotChanges: changes.slice(1) });
		const rect = await action.first().boundingBox();
		await win.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
		await expect(action).toHaveCount(1);
		await expect(needs).toHaveText("For you 5");
		const next = await action.boundingBox();
		await win.mouse.move(next.x + next.width / 2, next.y + next.height / 2);
		await win.mouse.down({ clickCount: 2 });
		await win.mouse.up({ clickCount: 2 });
		decisions.push({ request: changes[0].request, accept });
		assert.deepEqual((await log()).clicks, decisions);
		await answer("applied", initial);
		await action.press("Enter");
		await expect(action).toHaveCount(0);
		await expect(needs).toHaveText("For you 4");
		decisions.push({ request: changes[1].request, accept });
		assert.deepEqual((await log()).clicks, decisions);
	}
	await d.close();
});

test("same-name conversations open distinct drafts and a double click acknowledges only one result", async (t) => {
	const { d, win, button, log, answer, publish, initial, rows } =
		await seeDesktop(t);
	const twins = [1, 3].map((id) => ({
		...rows[0],
		id: String(id),
		name: "Review",
	}));
	const pair = { ...initial, rows: twins };
	await publish(pair);
	await d.resize(560, 360);
	const open = (id) =>
		win.getByRole("link", { name: `Open Review #${id}`, exact: true }).click();
	const reply = win.getByRole("textbox", { name: "Message" });
	for (const id of [1, 3]) {
		await expect(win.locator(`.db-row[data-id="${id}"] .db-number`)).toHaveText(
			`#${id}`,
		);
		await expect(button(`Done Review #${id}`)).toBeVisible();
	}
	await d.shot("same-name");
	await open(3);
	await expect(win.locator(".chat-bar")).toContainText("#3 ·");
	await reply.fill("Only for the second worker");
	await button("Back").click();
	await open(1);
	await expect(reply).toHaveValue("");
	await button("Back").click();
	await open(3);
	await expect(reply).toHaveValue("Only for the second worker");
	await reply.clear();
	await button("Back").click();
	await d.resize(760, 680);
	const finished = (id) => ({
		...pair,
		rows: twins.map((row) =>
			row.id === id
				? {
						...row,
						section: "Done recently",
						reason: "Done",
						activity: "Done",
						action: "Undo",
						history: "9",
					}
				: row,
		),
	});
	await answer("applied", finished("3"));
	await button("Done Review #3").press("Enter");
	await expect(button("Undo Review #3")).toBeVisible();
	assert.deepEqual((await log()).clicks, [
		{ id: "3", turn: "a", history: "7", action: "Done" },
	]);
	await answer("applied", pair);
	await button("Undo Review #3").click();
	await expect(button("Done Review #3")).toBeVisible();

	// Let the reply move the next result under the pointer between presses.
	await answer("applied", finished("1"));
	const rect = await button("Done Review #1").boundingBox();
	await win.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
	await expect(button("Undo Review #1")).toBeVisible();
	assert.deepEqual(await button("Done Review #3").boundingBox(), rect);
	await win.mouse.down({ clickCount: 2 });
	await win.mouse.up({ clickCount: 2 });
	await expect(button("Done Review #3")).toBeVisible();
	assert.deepEqual((await log()).clicks.slice(2), [
		{ id: "1", turn: "a", history: "7", action: "Done" },
	]);
	await d.close();
});

test("See dashboard follows Core through lost replies, navigation and put-away Undo", async (t) => {
	const { d, win, button, log, answer, publish, initial, rows, away } =
		await seeDesktop(t);
	const done = button("Done Map the cliffs #1");
	assert.equal((await log()).reads[0], 1);
	const fonts = await win.evaluate(async () => {
		await document.fonts.ready;
		return [...document.fonts]
			.filter((f) => f.family === "DashboardInter")
			.map((f) => f.status);
	});
	assert.deepEqual(
		(await win.consoleMessages())
			.filter((m) => /content security policy/i.test(m.text()))
			.map((m) => m.text()),
		[],
	);
	assert.deepEqual(fonts, ["loaded"]);
	await d.shot("dashboard-wide");
	await d.resize(760, 680);
	await d.shot("dashboard-narrow");
	const before = (await log()).reads.length;
	await win.evaluate((s) => {
		window.fixture.publish(s);
		window.fixture.publish(s);
		window.fixture.publish({
			...s,
			checked: 10,
			checkedIds: s.checkedIds.slice(0, 10),
			failed: [{ id: "11", name: "Archived" }],
		});
	}, initial);
	await expect(win.getByText(/Checked 10 of 11/)).toBeVisible();
	assert.equal((await log()).reads.length - before, 2);
	const first = win.locator('.db-name a[href="#conversation/1"]');
	await done.focus();
	await publish();
	await expect(win.getByText(/updates paused/)).toBeVisible();
	await expect(done).toHaveCount(0);
	await expect(win.locator(".db-row")).toHaveCount(10);
	await expect(first).toBeFocused();
	await publish(initial);
	await expect(done).toBeVisible();
	await expect(first).toBeFocused();
	await expect(first).toBeInViewport();
	assert.deepEqual((await log()).clicks, []);
	const recent = {
		...initial,
		rows: [
			{
				...rows[0],
				history: "9",
				section: "Done recently",
				reason: "Done",
				activity: "Done",
				action: "Undo",
			},
			...rows.slice(1),
		],
	};
	await answer("failed", initial);
	await done.click();
	await expect(win.locator(".db-warning[role=alert]")).toBeVisible();
	await answer("unknown", recent);
	await done.click();
	const undo = button("Undo Map the cliffs #1");
	await expect(undo).toBeVisible();
	assert.deepEqual((await log()).clicks.slice(1), [
		{ id: "1", turn: "a", history: "7", action: "Done" },
	]);
	await answer("stale", recent);
	await undo.click();
	await expect(win.getByText(/Undo was not applied/)).toBeVisible();
	await answer("applied", initial);
	await undo.click();
	await expect(done).toBeVisible();
	await win.evaluate((s) => window.fixture.answer("applied", s, true), recent);
	await done.dblclick();
	await win.evaluate(() => window.fixture.release());
	await expect(undo).toBeVisible();
	assert.equal((await log()).clicks.length, 5);
	await expect(win.locator(".db-warning[role=alert]")).toHaveCount(0);
	await win.evaluate((s) => window.fixture.publish(s), initial);
	const last = win.locator('.db-name a[href="#conversation/10"]');
	await last.focus();
	const scroll = () => win.locator(".db-list").evaluate((e) => e.scrollTop);
	const top = await scroll();
	assert.ok(top > 0);
	await last.click();
	await button("Journal").click();
	const events = win.locator(".see-event strong");
	await expect(events).toHaveText([
		"Interrupted by you",
		"Resumed",
		"Interrupted by you",
	]);
	const updated = [
		{ history: "10", at: 1798000100, actor: "You", event: "Done", turn: "b" },
		...initial.events,
	];
	await publish({ ...initial, events: updated });
	await expect(events).toHaveText([
		"Done by you",
		"Interrupted by you",
		"Resumed",
		"Interrupted by you",
	]);
	assert.equal((await log()).histories.at(-1), "10");
	await button("Back").click();
	await expect(last).toBeFocused();
	assert.equal(await scroll(), top);
	await last.click();
	await button("Journal").click();
	const arrivals = Array.from({ length: 10 }, (_, i) => ({
		...rows[0],
		id: String(12 + i),
		name: "Review",
	}));
	await publish({
		...initial,
		rows: [...arrivals, ...rows],
		checked: 21,
		total: 21,
		checkedIds: [...initial.checkedIds, ...arrivals.map((r) => r.id)],
		events: updated,
	});
	await expect(win.locator(".db-row")).toHaveCount(20);
	await expect(events).toHaveText([
		"Done by you",
		"Interrupted by you",
		"Resumed",
		"Interrupted by you",
	]);
	await button("Back").click();
	await expect(last).toBeFocused();
	await expect(last).toBeInViewport({ ratio: 1 });
	await last.click();
	await publish({
		...initial,
		rows: [...rows.slice(0, 9), { ...rows[0], name: rows[9].name, id: "10" }],
	});
	await expect(win.locator('.db-row[data-id="10"]')).toHaveAttribute(
		"data-section",
		"Your turn",
	);
	await button("Back").click();
	await expect(last).toBeVisible();
	await expect(last).toBeFocused();
	await expect(last).toBeInViewport();
	const secondNode = win.locator('.db-list a[href="#node/1"]').last();
	await expect(win.locator('.db-list a[href="#node/1"]')).toHaveCount(2);
	await secondNode.focus();
	const atNode = await scroll();
	await secondNode.click();
	await expect(d.title()).toHaveValue("Coastal walks");
	await button("Back").click();
	await expect(secondNode).toBeFocused();
	assert.equal(await scroll(), atNode);
	await win.locator(".db-top").first().dblclick();
	await expect(d.title()).toHaveValue("Coastal walks");
	await button("Conversations").click();
	await button("All conversations").click();
	await expect(win.locator(".past-badge").first()).toHaveAttribute(
		"title",
		"Finished",
	);
	await expect(win.locator(".directory .activity")).not.toHaveText([
		"Finished",
	]);
	await answer("applied", { ...initial, putAwayUndo: [] });
	await button("Undo").click();
	await expect(button("Undo")).toHaveCount(0);
	assert.deepEqual((await log()).clicks.at(-1), away);
	await win.locator("#page-3").click();
	await button("Close Coastal walks").click();
	await button("Conversations").click();
	await button("Collapse Coastal walks").click();
	await d.close();
	const reopened = await d.launch();
	await expect(reopened.locator(".db-row").first()).toBeVisible();
	await expect(
		reopened.getByRole("button", { name: "Expand Coastal walks" }),
	).toBeVisible();
	for (const name of [
		"All conversations",
		"+ New",
		"New Claude",
		"Start in background",
		"Conversations",
	])
		await reopened.getByRole("button", { name, exact: true }).click();
	await reopened.evaluate((s) => window.fixture.publish(s), {
		...initial,
		terminal: [{ id: "12", name: "Pack a lunch" }],
	});
	await reopened.getByRole("link", { name: "Open Pack a lunch" }).click();
	const creates = join(d.home, "creates");
	await expect.poll(() => existsSync(creates)).toBe(true);
	assert.equal(readFileSync(creates, "utf8").trim().split("\n").length, 1);
	await d.close();
});

// The only invented boundary is the Window bridge in this temporary preload.
function inventedAct(context) {
	const dirty = new Set(),
		calls = [];
	let fault,
		replyLost = false,
		release,
		paused;
	const state = {
		change: "0",

		draft: "From Core",
		work: { kind: "running", turn: "t1" },
		current: true,
		requests: [],
		attempts: [],
		warning: null,
	};
	function publish(patch) {
		Object.assign(state, patch);
		state.change = String(Number(state.change) + 1);
		for (const notify of dirty) notify();
	}
	context.exposeInMainWorld("actTrial", {
		news: (current = true) => {
			state.current = current;
			for (const notify of dirty) notify();
		},
		delivered: (attempt) => {
			state.attempts = [{ ...attempt, state: "delivered" }];
			for (const notify of dirty) notify();
		},
		loseEditThenRefuse: () => {
			fault = "edit";
		},
		publish,
		calls: () => calls,
		lose: () => {
			replyLost = true;
		},
		pause: () => {
			paused = new Promise((resolve) => {
				release = resolve;
			});
		},
		release: () => {
			release();
			paused = undefined;
		},
		snapshot: () => state,
	});
	return {
		onDashboard: (fn) => {
			dirty.add(fn);
			return () => dirty.delete(fn);
		},
		dashboard: async () => ({
			checkedIds: ["1"],
			rows: [],
			total: 1,
			checked: 1,
			putAwayUndo: [],
			terminal: [],
			failed: [],
			issues: state.attempts
				.filter((a) => a.state === "unknown")
				.map((a) => ({ id: "1", name: "Codex #1", attempt: a.id })),
		}),
		act: async (id, request) => {
			const r = request;
			calls.push({ id, ...r });
			const reply = (outcome = "applied") => ({
				snapshot: {
					...state,
					permission: state.requests.length > 0,
					requests: r.kind === "inspect" ? state.requests : [],
				},
				outcome,
				message: null,
			});
			if (r.kind === "inspect") return reply();
			if (fault === "read" && r.kind === "read") {
				fault = "send";
				return undefined;
			}
			if (r.kind === "read")
				return reply(
					r.client && !state.attempts.some((a) => a.client === r.client)
						? "missing"
						: "applied",
				);
			if (paused) await paused;
			if (fault === "edit" && r.kind === "edit") {
				state.draft = r.text;
				fault = "read";
				return undefined;
			}
			if (fault === "send" && r.kind === "send") {
				fault = undefined;
				return reply("rejected");
			}
			if (r.change !== undefined && r.change !== state.change)
				return reply("rejected");
			if (r.kind === "send" || r.kind === "edit") {
				state.draft = r.kind === "edit" ? r.text : "";
				if (state.draft === "Keep at close") console.log("Saved at close");
			}
			if (r.kind === "send") {
				const later = r.mode === "Later";
				state.attempts.push({
					id: r.client,
					client: r.client,
					text: r.text,
					mode: r.mode,
					atMs: Date.now(),
					state: later ? "queued" : "unknown",
					queue: later ? "q" : null,
					removing: false,
					retryable: !later,
					warning: null,
				});
				if (!later) state.work = { kind: "running", turn: "t2" };
			}
			if (r.kind === "retry" || r.kind === "remove")
				state.attempts = state.attempts.filter((a) => a.id !== r.attempt);
			if (r.kind === "stop") state.work = { kind: "stopped", turn: r.turn };
			if (r.kind === "resume") state.work = { kind: "running", turn: "t3" };
			if (r.kind === "answer")
				state.requests = state.requests.filter((q) => q.key !== r.key);
			publish({});
			if (replyLost) {
				replyLost = false;
				return undefined;
			}
			return reply();
		},
	};
}

test("Act panel sends once, keeps drafts and exposes the exact approval and uncertain delivery", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	const daemon = await sharedDaemon(t, d.home);
	const preload = join(checkout, "desktop/preload.cjs");
	const marker = "onClose: (drain) => {";
	writeFileSync(
		preload,
		readFileSync(preload, "utf8").replace(
			marker,
			`...(${inventedAct.toString()})(contextBridge),\n${marker}`,
		),
	);
	const win = await d.launch(d.profile, undefined, [1440, 850]);
	const button = (name) => win.getByRole("button", { name, exact: true });
	const field = win.getByRole("textbox", { name: "Message" });
	const calls = async (kind) =>
		(await win.evaluate(() => window.actTrial.calls())).filter(
			(r) => r.kind === kind,
		);
	const publish = (patch) =>
		win.evaluate((s) => window.actTrial.publish(s), patch);
	for (const name of ["All conversations", "+ New", "New Codex", "Start Codex"])
		await button(name).click();
	const row = win.locator(".session-open").first();
	await expect(row).toBeVisible();
	const [thread] = daemon.threads.values();
	thread.turns = [
		{
			id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
			completedAt: 15,
			status: "completed",
			items: [
				{
					type: "userMessage",
					clientId: null,
					content: [{ type: "text", text: "Where do we start?" }],
				},
				{
					type: "agentMessage",
					phase: "final_answer",
					text: "Start at the lighthouse and follow the coastal path.",
				},
			],
		},
	];
	await row.click();
	await expect(field).toHaveValue("From Core");
	await expect(win.getByText("Where do we start?")).toBeVisible();
	// Delivery on the same turn must refresh history without a See change.
	const steer = {
		client: crypto.randomUUID(),
		id: "51",
		text: "Take the ferry",
		mode: "Now",
	};
	daemon.fault = "id";
	await win.evaluate((a) => window.actTrial.delivered(a), steer);
	await expect(win.locator(".chat-error")).toContainText(
		"Showing earlier history",
	);
	await expect(win.locator(".outgoing")).toContainText(steer.text);
	daemon.fault = undefined;
	thread.turns[0].items.push({
		type: "userMessage",
		clientId: steer.client,
		content: [{ type: "text", text: steer.text }],
	});
	daemon.changed(thread);
	await expect(win.locator(".outgoing")).toHaveCount(0);
	await expect(win.getByText(steer.text, { exact: true })).toHaveCount(1);
	await publish({ attempts: [] });
	await field.fill("Keep this draft");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("Keep this draft");
	await button("Close conversation").click();
	await row.click();
	await expect(field).toHaveValue("Keep this draft");
	await button("When it has time").click();
	await field.press("Enter");
	await expect(win.locator(".outgoing")).toContainText("Queued");
	await button("Stop").click();
	await expect(win.getByText(/1 message waits/)).toBeVisible();
	await button("Remove").click();
	await expect(win.locator(".outgoing")).toHaveCount(0);
	await button("Resume").click();
	await button("Stop").click();
	await expect(button("Resume")).toBeVisible();
	await win.evaluate(() => {
		window.actTrial.lose();
		window.actTrial.pause();
	});
	await field.fill("Look at the tide first");
	await field.press("Enter");
	await expect.poll(async () => (await calls("send")).length).toBe(2);
	await field.fill("And the weather");
	await win.evaluate(() => window.actTrial.release());
	await expect(win.getByText("This may not have arrived")).toBeVisible();
	await expect(field).toHaveValue("And the weather");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("And the weather");
	assert.deepEqual(
		(await calls("send")).map((r) => r.mode),
		["Later", "Now"],
	);
	await button("Back").click();
	await button("Conversations").click();
	await win.getByRole("button", { name: /Codex #1 · Check delivery/ }).click();
	await expect(win.getByText("Look at the tide first")).toBeVisible();
	await button("Send again").click();
	assert.equal((await calls("retry")).length, 0);
	await button("Send anyway").click();
	await expect(win.locator(".outgoing")).toHaveCount(0);
	assert.notEqual(
		(await calls("retry"))[0].client,
		(await calls("send"))[1].client,
	);
	const prompt = {
		kind: "command",
		key: "a",
		command: "printf 'Check the tide' > tide.txt\necho done\u202e",
		cwd: "/walks",
		environmentId: "local",
		reason: "Save a plan?",
		networkApprovalContext: null,
		additionalPermissions: null,
		accept: true,
		answering: false,
	};
	await publish({ requests: [prompt] });
	await expect(win.locator(".permission pre")).toHaveText(
		prompt.command.replace("\u202e", "⟦U+202E⟧"),
	);
	await win.evaluate(() => window.actTrial.news(false));
	await expect(button("Allow")).toBeDisabled();
	await win.locator(".composer textarea").fill("New instruction");
	await expect(button("Send")).toBeEnabled();
	await win.locator(".composer textarea").fill("");
	await win.evaluate(() => window.actTrial.news(true));
	await expect(button("Allow")).toBeEnabled();
	for (let i = 0; i < 90; i++) await win.evaluate(() => window.actTrial.news());
	assert.equal((await calls("inspect")).length, 1);
	await d.shot("act-wide");
	await d.resize(760, 680);
	await d.shot("act-narrow");
	await button("Allow").hover();
	await win.mouse.down();
	await publish({
		requests: [{ ...prompt, key: "new", reason: "New command" }],
	});
	await expect(win.getByText("New command")).toBeVisible();
	await win.mouse.up();
	assert.equal((await calls("answer")).length, 0);
	await button("Deny").click();
	await expect(button("Deny")).toHaveCount(0);
	await publish({ requests: [{ ...prompt, key: "b" }] });
	await button("Allow").click();
	await expect(button("Allow")).toHaveCount(0);
	assert.deepEqual(
		(await calls("answer")).map((r) => [r.key, r.decision]),
		[
			["new", "decline"],
			["b", "accept"],
		],
	);
	await field.fill("My local draft");
	await publish({ warning: "News during typing" });
	await expect(win.getByText("News during typing")).toBeVisible();
	await expect(field).toHaveValue("My local draft");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("My local draft");
	// A pressed control belongs to the change that was on screen.
	const stop = button("Stop");
	const before = (await calls("stop")).length;
	await stop.hover();
	await win.mouse.down();
	await publish({ warning: "New information" });
	await expect(win.getByText("New information")).toBeVisible();
	await win.mouse.up();
	await expect(stop).toBeEnabled();
	assert.equal((await calls("stop")).length, before);
	await win.evaluate(() => window.actTrial.lose());
	await stop.click();
	await expect(button("Resume")).toBeEnabled();
	await publish({ warning: "Updated after stop" });
	await expect(win.getByText("Updated after stop")).toBeVisible();
	await expect(win.getByText(/Checking what happened/)).toHaveCount(0);
	assert.equal((await calls("stop")).length, before + 1);
	await button("Resume").click();
	await expect(stop).toBeEnabled();

	// A pre-send autosave must never clean the new editor, even on identical text.
	await win.evaluate(() => window.actTrial.pause());
	await field.fill("A");
	await expect.poll(async () => (await calls("edit")).at(-1).text).toBe("A");
	await field.fill("AB");
	await field.press("Enter");
	await field.fill("A");
	await win.evaluate(() => window.actTrial.release());
	await expect.poll(async () => (await calls("send")).at(-1).text).toBe("AB");
	await expect(stop).toBeEnabled();
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("A");
	assert.equal((await calls("send")).filter((r) => r.text === "AB").length, 1);
	await button("Close conversation").click();
	await button("Conversations").click();
	await button("All conversations").click();
	await button("Close conversation").click();
	await row.click();
	await expect(field).toHaveValue("A");

	// A rejected send cannot certify a preceding edit whose reply and readback were lost.
	await win.evaluate(() => {
		window.actTrial.loseEditThenRefuse();
		window.actTrial.pause();
	});
	await field.fill("B");
	await expect.poll(async () => (await calls("edit")).at(-1).text).toBe("B");
	await field.fill("A");
	await field.press("Enter");
	await win.evaluate(() => window.actTrial.release());
	await expect.poll(async () => (await calls("send")).at(-1).text).toBe("A");
	await expect(field).toHaveValue("A");
	await expect
		.poll(() => win.evaluate(() => window.actTrial.snapshot().draft))
		.toBe("A");

	// A later refresh must not bring the submitted words back.
	await field.fill("Last message");
	await field.press("Enter");
	await expect
		.poll(async () => (await calls("send")).at(-1).text)
		.toBe("Last message");
	await publish({ warning: "After submission" });
	await expect(win.getByText("After submission")).toBeVisible();
	await expect(field).toHaveValue("");
	assert.equal(await win.evaluate(() => window.actTrial.snapshot().draft), "");
	assert.equal((await calls("remove"))[0].queue, "q");
	const closed = win.waitForEvent(
		"console",
		(msg) => msg.text() === "Saved at close",
	);
	await field.fill("Keep at close");
	await Promise.all([closed, d.close()]);
});

test("Nodes counts Markdown tasks, shares the menu and returns to the folded branch", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[
			1,
			"a",
			"Coast",
			"## Coast\n\nCheck `wind`\n\n- [ ] a\n- [x] b\n\n~~~\n- [ ] sample\n~~~",
			null,
		],
		[2, "b", "Cliff", "- [ ] c\n- [ ] d", 1],
	]);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await button("Nodes").click();
	const list = win.locator(".nodes");
	await expect(list.locator("li > small")).toHaveText(["1 to do", "2 to do"]);
	await button("Fold Coast").click();
	await expect(list.locator("li > small")).toHaveText("3 to do");
	await button("Hide Nodes").click();
	await button("Actions for Coast").click();
	await expect(button("Add child")).toBeVisible();
	await win.keyboard.press("Escape");
	await list.getByRole("link", { name: "Coast" }).click();
	await expect(d.title()).toHaveValue("Coast");
	const lines = win.locator(".editor .cm-line");
	await expect(lines.first()).toHaveText("## Coast");
	await expect(lines.first().locator("span").first()).toHaveCSS(
		"font-family",
		/Source Serif/,
	);
	await expect(lines.nth(2)).toHaveCSS("font-family", /DashboardInter/);
	await expect(lines.nth(2)).toHaveCSS("font-size", "16px");
	await expect(lines.nth(2).getByText("wind", { exact: true })).toHaveCSS(
		"font-family",
		/monospace/,
	);
	const number = button("Copy node number 1");
	await number.click();
	await expect(number).toHaveText("Copied");
	await d.body().press("Control+End");
	await d.body().press("Control+v");
	await expect(d.body()).toContainText("~~~1");
	await d.body().press("Control+z");
	await d.saved();
	await button("Back").click();
	await expect(button("Unfold Coast")).toBeVisible();
	await button("New conversation on Coast").click();
	await expect(win.locator(".node-start textarea")).toBeFocused();
	await d.close();
});

test("one conversation fits the sidebar without a scrollbar", async (t) => {
	const { d, win, publish, initial, rows } = await seeDesktop(t);
	await publish({ ...initial, rows: [rows[0]] });
	const items = win.locator(
		'.rail section[aria-label="Conversations"] .rail-items',
	);
	await expect(items.locator(".rail-row")).toHaveCount(1);
	assert.equal(
		await items.evaluate((el) => el.scrollHeight - el.clientHeight),
		0,
	);
	await expect(win.locator('.rail section[aria-label="Spaces"]')).toBeVisible();
	await d.close();
});

for (const volume of ["few", "many"])
	test(`real frame keeps place with ${volume} records`, async (t) => {
		const { d, win, button } = await seeDesktop(t, volume);
		const side = win.locator(".rail");
		const chat = side.locator('button[title^="Map the cliffs #1"]');
		const shot = async (name, width) => {
			await win.evaluate(() => document.fonts.ready.then(() => true));
			await expect(button("Close window")).toBeInViewport({ ratio: 1 });
			assert.equal(
				await win.evaluate(() => document.documentElement.scrollWidth),
				width,
			);
			await d.shot(`${volume}-${name}-${width}`);
		};
		for (const w of [1440, 1120, 760]) {
			await d.resize(w, w === 1440 ? 900 : 760);
			await button("Conversations").click();
			await shot("conversations", w);
			await button("Nodes").click();
			await shot("nodes", w);
			await win.locator(".node-title a").first().click();
			const editor = win.locator(".editor");
			await expect(d.title()).toHaveValue("Coastal walks");
			await shot("node", w);
			const box = await editor.boundingBox();
			await win.locator(".session-open").first().click();
			await expect(button("Journal")).toBeVisible();
			await expect(win.locator(".read-log")).toContainText("25 miles");
			await expect(win.locator(".composer .write-send")).toBeInViewport({
				ratio: 1,
			});
			await shot("beside", w);
			const draft = win.getByRole("textbox", { name: "Message" });
			await draft.fill("Walk at low tide");
			assert.deepEqual(await editor.boundingBox(), box);
			await expect(
				win.locator(".conversation-item[data-open=true] .chat"),
			).toHaveCount(1);
			await expect(win.locator(".here .chat .chat-bar")).toHaveCount(0);
			await button("Open in middle").click();
			await expect(win.locator(".chat")).toHaveAttribute("data-middle", "true");
			await shot("chat", w);
			const history = win.locator(".chat .read-log");
			await history.evaluate((e) => {
				e.scrollTop = 47;
				e.dispatchEvent(new Event("scroll"));
			});
			const top = await history.evaluate((e) => e.scrollTop);
			assert.ok(top > 0);
			await expect(draft).toHaveValue("Walk at low tide");
			await button("Conversations").click();
			await button("Back").click();
			await expect.poll(() => history.evaluate((e) => e.scrollTop)).toBe(top);
			await button("Back").click();
			await expect(win.locator(".chat")).toHaveAttribute(
				"data-middle",
				"false",
			);
			await expect(draft).toHaveValue("Walk at low tide");
			await draft.fill("");
			await button("Close conversation").click();
			assert.deepEqual(await editor.boundingBox(), box);
			await chat.click({ button: "middle" });
			await expect(d.title()).toHaveValue("Coastal walks");
			await chat.click();
			await expect(win.getByRole("tab", { selected: true })).toHaveText(
				"Map the cliffs",
			);
			await expect(
				win.getByRole("tab", { name: "Map the cliffs" }),
			).toHaveCount(1);
			await button("Back").click();
		}
		await d.close();
		const reopened = await d.launch();
		await expect(
			reopened.getByRole("tab", { name: "Map the cliffs" }),
		).toHaveCount(1);
		await expect(d.title()).toHaveCount(0);
		await d.close();
	});

test("frame buttons stay reachable with overflowing tabs and close still drains", async (t) => {
	const d = desktop(t);
	const db = seedTree(
		t,
		d.profile,
		d.database,
		Array.from({ length: 9 }, (_, i) => [
			i + 1,
			String(i),
			`Long title for tab ${i + 1}`,
			"",
			null,
		]),
	);
	const win = await d.launch(d.profile, undefined, [560, 360]);
	for (const row of await d.rows().all()) await row.click();
	const button = (name) => win.getByRole("button", { name, exact: true });
	// Headless Ozone has no window manager. Observe the native calls at its boundary.
	const calls = await d.evaluateHandle(({ BrowserWindow }) => {
		const window = BrowserWindow.getAllWindows()[0],
			log = [];
		window.minimize = () => log.push("minimize");
		window.maximize = () => log.push("maximize");
		window.isMaximized = () => log.at(-1) === "maximize";
		window.unmaximize = () => log.push("restore");
		return log;
	});
	for (const name of [
		"Minimize",
		"Maximize or restore",
		"Maximize or restore",
	]) {
		await expect(button(name)).toBeInViewport({ ratio: 1 });
		await button(name).click();
	}
	await expect
		.poll(() => calls.jsonValue())
		.toEqual(["minimize", "maximize", "restore"]);
	db.exec(
		"CREATE TRIGGER reject_frame BEFORE INSERT ON frame BEGIN SELECT RAISE(ABORT,'full'); END",
	);
	await button("Close window").click();
	await expect(win.getByRole("alert")).toContainText("layout save");
	db.exec("DROP TRIGGER reject_frame");
	await d.retry();
	await d.close();
});

test("Go to anything adds background tabs without changing the node or Forward", async (t) => {
	const d = desktop(t);
	seedTree(
		t,
		d.profile,
		d.database,
		["Forest", "Village", "Shore", "Mountain"].map((name, i) => [
			i + 1,
			String(i),
			name,
			"",
			null,
		]),
	);
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	await win.locator("#page-1").click();
	await win.locator("#page-2").click();
	await button("Back").click();
	for (const [name, gesture] of [
		["Shore", { modifiers: ["Control"] }],
		["Mountain", { button: "middle" }],
	]) {
		await win.keyboard.press("Control+k");
		await win.locator(".finder input").fill(name);
		await win
			.locator(".matches button")
			.filter({ hasText: name })
			.click(gesture);
		await expect(win.getByRole("dialog")).toHaveCount(0);
		await expect(win.getByRole("tab", { name })).toBeVisible();
		await expect(d.title()).toHaveValue("Forest");
		await expect(button("Forward")).toBeEnabled();
	}
	await button("Forward").click();
	await expect(d.title()).toHaveValue("Village");
	await d.close();
});

test("closing the last chat returns to Conversations", async (t) => {
	const { win, d, button } = await seeDesktop(t, "few");
	await win.locator('.rail-row[title^="Map the cliffs #1"]').click();
	await expect(win.getByRole("tab", { selected: true })).toHaveText(
		"Map the cliffs",
	);
	await win.keyboard.press("Alt+w");
	await expect(button("Conversations")).toHaveAttribute("aria-current", "true");
	await expect(win.getByRole("tab")).toHaveCount(0);
	await d.close();
});

for (const volume of ["few", "many"])
	test(`space membership and independent tabs with ${volume} records`, async (t) => {
		const { d, win, button } = await seeDesktop(t, volume);
		const spaces = win.locator('section[aria-label="Spaces"]');
		const all = spaces.getByRole("button", {
			name: "All of this computer",
			exact: true,
		});
		const scope = spaces.getByRole("button", { name: "Walks", exact: true });
		await win.locator("#page-3").click();
		await button("New space").click();
		const dialog = win.getByRole("dialog");
		await dialog.getByLabel("Name of the space").fill("Walks");
		await dialog
			.getByRole("checkbox", { name: "Coastal walks", exact: true })
			.check();
		await expect(
			dialog.getByRole("checkbox", { name: "Distances" }),
		).toBeDisabled();
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await expect(dialog.getByRole("button", { name: "Done" })).toBeInViewport(
				{ ratio: 1 },
			);
			const summary = dialog.locator(".space-edit > section").last();
			await expect(summary).toContainText("and 1 below it");
			// Both inventories have ten links. Only the dashboard snapshot is smaller.
			await expect(summary.locator(".pick")).toHaveCount(9);
			await expect(summary).toContainText("2 more");
			await d.shot(`${volume}-editor-${width}`);
		}
		await dialog.getByRole("button", { name: "Done" }).click();
		await expect(scope).toHaveAttribute("aria-current", "true");
		await expect(d.rows()).toHaveText(["Coastal walks", "Distances"]);
		await expect(win.getByRole("tab")).toHaveCount(0);
		await expect(scope).toHaveAttribute(
			"title",
			volume === "few"
				? "Walks · 3 need you · 0 working"
				: "Walks · 4 need you · 6 working",
		);
		await expect(
			win.locator('.rail section[aria-label="Conversations"] .rail-row'),
		).toHaveCount(volume === "few" ? 3 : 10);
		await expect(button("Conversations")).toHaveAttribute(
			"aria-current",
			"true",
		);
		await win.locator("#page-1").click();
		await win.getByRole("tab", { name: "Coastal walks" }).dblclick();
		const field = win.getByLabel("Tab name", { exact: true });
		await field.fill("Route");
		await field.press("Enter");
		await expect(win.getByRole("tab", { name: "Route" })).toBeVisible();
		await all.click();
		await expect(d.title()).toHaveValue("Distances");
		await win.evaluate(() =>
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "@",
					code: "Digit2",
					altKey: true,
					shiftKey: true,
					bubbles: true,
					cancelable: true,
				}),
			),
		);
		await expect(scope).toHaveAttribute("aria-current", "true");
		await win.keyboard.press("Alt+Shift+ArrowUp");
		await expect(all).toHaveAttribute("aria-current", "true");
		await win.keyboard.press("Alt+Shift+ArrowDown");
		await expect(d.title()).toHaveValue("Coastal walks");
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await button("Nodes").click();
			await expect(win.locator(".node-title a")).toHaveCount(2);
			await d.shot(`${volume}-scope-nodes-${width}`);
			await button("Conversations").click();
			await expect(button("Done Map the cliffs #1")).toBeVisible();
			await d.shot(`${volume}-scope-chats-${width}`);
		}
		await win.getByRole("tab", { name: "Route" }).click();
		await d.body().click();
		await win.keyboard.press("Control+End");
		await d.close();
		const next = await d.launch();
		await expect(
			next.getByRole("tab", { name: "Route", selected: true }),
		).toBeVisible();
		await expect(d.title()).toHaveValue("Coastal walks");
		await expect(d.body()).toBeFocused();
		await next.keyboard.insertText("Trail");
		await expect(d.body()).toContainText("Trail");
		await d.saved();
		await next.getByRole("button", { name: "Edit Walks" }).click();
		for (const name of ["Remove space", "Confirm removal"])
			await next.getByRole("button", { name }).click();
		await expect(d.title()).toHaveValue("Distances");
		await expect(
			next.getByRole("button", { name: "Walks", exact: true }),
		).toHaveCount(0);
		await d.close();
	});

test("starting without a node saves the destination before launch, even across a crash", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const db = seedTree(t, d.profile, d.database, [
		[1, "root", "Atlas", "", null],
	]);
	let w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await click("New space");
	await w.getByLabel("Name of the space").fill("Loose");
	await click("Done");
	await click("All conversations");
	await click("+ New");
	await click("New Codex");
	await plannedFolder(w, d.profile);
	db.exec(
		"CREATE TRIGGER refuse BEFORE INSERT ON frame BEGIN SELECT RAISE(ABORT,'blocked'); END",
	);
	await click("Start Codex");
	await expect(w.getByRole("alert")).toContainText("layout");
	assert.equal(daemon.threads.size, 0);
	db.exec("DROP TRIGGER refuse");
	await d.retry();
	await expect(w.getByRole("alert")).toHaveCount(0);
	await click("Start Codex");
	await expect(w.locator(".session-open")).toContainText("No node");
	await d.crash();
	w = await d.launch();
	await expect(w.locator(".session-open")).toContainText("No node");
	await click("All of this computer");
	await click("All conversations");
	await expect(w.locator(".session-open")).toHaveCount(1);
	assert.equal(daemon.threads.size, 1);
	await d.close();
});

test("a space follows a moved branch, and an outside visit never adds it", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Island", "", null],
		[2, "b", "Bay", "", 1],
		[3, "c", "Village", "", null],
	]);
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await w.locator("#page-1").click({ button: "right" });
	await w
		.getByRole("dialog")
		.getByRole("button", { name: "New space" })
		.click();
	await expect(d.rows()).toHaveText(["Island", "Bay"]);
	await w.keyboard.press("Control+k");
	await w.locator(".finder input").fill("Village");
	await w.locator(".matches button").filter({ hasText: "Village" }).click();
	await expect(d.title()).toHaveValue("Village");
	await click("Nodes");
	await expect(w.locator(".node-title a")).toHaveText(["Island", "Bay"]);
	await click("All of this computer");
	await w.locator("#page-2").press("Alt+ArrowLeft");
	await expect(
		w.locator("#page-1").locator("../..").locator("#page-2"),
	).toHaveCount(0);
	await w.locator("#page-1").click({ button: "right" });
	await click("Go to its space");
	await expect(d.rows()).toHaveText(["Island"]);
	await expect(w.locator(".node-title a")).toHaveText(["Island"]);
	await expect(w.getByRole("tab")).toHaveText(["Island", "Village"]);
	await d.close();
});

test("space and tab edits survive a Core outage", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "Island", "", null]]);
	const w = await d.launch();
	const button = (name) => w.getByRole("button", { name, exact: true });
	const offline = async () => {
		await stopTrial(d.profile, "SIGKILL");
		await expect(w.locator("footer")).toContainText("Reconnecting");
	};
	await button("New space").click();
	const name = w.getByLabel("Name of the space");
	await name.fill("Voyage");
	const pick = w.getByRole("checkbox", { name: "Island", exact: true });
	await pick.check();
	await offline();
	await expect(button("Done")).toBeDisabled();
	await expect(pick).toBeChecked();
	await expect(name).toHaveValue("Voyage");
	trial(d.profile, d.home);
	await button("Done").click({ timeout: 10000 });
	await w.locator("#page-1").click();
	await w.getByRole("tab", { name: "Island" }).dblclick();
	const field = w.getByLabel("Tab name", { exact: true });
	await field.fill("Route");
	await offline();
	await field.press("Enter");
	await expect(w.getByRole("tab", { name: "Route" })).toBeVisible();
	await expect(w.locator("footer")).toContainText("layout");
	trial(d.profile, d.home);
	await expect(w.locator("footer")).not.toContainText("Reconnecting", {
		timeout: 10000,
	});
	await d.retry();
	await d.close();
	const next = await d.launch();
	await expect(next.getByRole("tab", { name: "Route" })).toBeVisible();
	await d.close();
});

test("indent by menu and keyboard skips hidden siblings in a space", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Island", "", null],
		[2, "b", "Bay", "", null],
		[3, "c", "Village", "", null],
	]);
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await click("New space");
	await w.getByLabel("Name of the space").fill("Voyage");
	for (const name of ["Island", "Village"])
		await w.getByRole("checkbox", { name, exact: true }).check();
	await click("Done");
	const village = w.locator("#page-3");
	const child = w.locator("#page-1").locator("../..").locator("#page-3");
	for (const menu of [false, true]) {
		await expect(d.rows()).toHaveText(["Island", "Village"]);
		if (menu) {
			await village.click({ button: "right" });
			await w.getByRole("button", { name: /^Indent/ }).click();
		} else await village.press("Alt+ArrowRight");
		await expect(child).toHaveCount(1);
		await click("All of this computer");
		await expect(d.rows()).toHaveText(["Island", "Village", "Bay"]);
		await village.press("Alt+ArrowLeft");
		await expect(child).toHaveCount(0);
		await village.press("Alt+ArrowDown");
		await expect(d.rows()).toHaveText(["Island", "Bay", "Village"]);
		await click("Voyage");
	}
	await d.close();
});

for (const volume of ["few", "many"])
	test(`pins, held chat, Also open and tab undo with ${volume} records`, async (t) => {
		const { win: w, d, button } = await seeDesktop(t, volume);
		const rail = w.locator(".rail");
		const map = rail.locator('button[title^="Map the cliffs #1"]');
		const pin = rail.getByRole("button", {
			name: "Pin Map the cliffs",
			exact: true,
		});
		await map.scrollIntoViewIfNeeded();
		const before = await map.boundingBox();
		await map.hover();
		await expect(pin.locator("..")).toHaveCSS("opacity", "1");
		assert.deepEqual(await map.boundingBox(), before);
		await pin.click();
		const pins = w.locator(".pins");
		await pins.locator("div").first().hover();
		await pins.getByRole("button", { name: "Hold Map the cliffs" }).click();
		const held = w.locator(".held");
		await expect(held.locator(".read-log")).toContainText("25 miles");
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await d.shot(`${volume}-held-${width}`);
		}
		await rail.locator('button[title^="Find a walking route #2"]').click();
		const middle = w.locator(".document");
		await expect(middle.locator(".read-log").last()).toContainText("25 miles");
		await held.getByRole("textbox", { name: "Message" }).fill("Keep walking");
		await middle
			.getByRole("textbox", { name: "Message" })
			.fill("Find a bridge");
		await button("Pinned").press("Enter");
		await expect(pins).toBeVisible();
		await d.shot(`${volume}-pin-menu`);
		await pins.locator("div").first().hover();
		await pins.getByRole("button", { name: "Release Map the cliffs" }).click();
		await w.keyboard.press("Escape");
		await expect(pins).toBeHidden();
		const right = w.locator(".companions");
		const node = right.getByRole("button", {
			name: "Coastal walks",
			exact: true,
		});
		await node.click();
		await right
			.locator(".neighbors")
			.getByText("Map the cliffs", { exact: true })
			.click();
		await expect(right).toContainText("Also open");
		await expect(right).toContainText("from Coastal walks");
		await expect(
			right.locator(".companion[data-open=true] .companion-heading .db-badge"),
		).toHaveCount(1);
		await expect(
			right.locator(".companion[data-open=true] .neighbors"),
		).toHaveCount(0);
		await expect(right.getByRole("textbox", { name: "Message" })).toHaveValue(
			"Keep walking",
		);
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			for (const pane of [right, middle])
				await expect(pane.locator(".composer .write-send")).toBeInViewport({
					ratio: 1,
				});
			await d.shot(`${volume}-also-${width}`);
		}
		await w.locator("#page-3").click();
		await button("Close Find a walking route").click();
		await button("Undo").click();
		await expect(d.title()).toHaveValue("Distances");
		await w.getByRole("tab", { name: "Find a walking route" }).click();
		await expect(right).toContainText("from Coastal walks");
		await expect(middle.getByRole("textbox", { name: "Message" })).toHaveValue(
			"Find a bridge",
		);
		for (const name of [
			"Plan the return",
			"Check train times",
			"Review the draft",
		]) {
			await right
				.getByRole("button", { name: "from Coastal walks", exact: true })
				.first()
				.click();
			await right
				.locator(".neighbors")
				.getByText(name, { exact: true })
				.click();
		}
		await expect(right.locator(".from")).toHaveCount(3);
		await right.getByRole("button", { name: "1 more" }).click();
		await expect(right.locator(".from")).toHaveCount(4);
		await right.locator(".from").first().click();
		await right.getByRole("button", { name: "Close all" }).click();
		await expect(right.locator(".cm-content")).toBeVisible();
		await expect(right).not.toContainText("Also open");
		await d.close();
		const next = await d.launch();
		await expect(next.locator(".pins")).toContainText("Map the cliffs");
		await d.close();
	});

test("a node moves from middle to beside and held with one editor and one undo history", async (t) => {
	const { win: w, button, d } = await seeDesktop(t, "few");
	await w.locator("#page-1").click();
	await d.body().press("Control+End");
	await w.keyboard.insertText(" dock");
	await expect(w.locator("footer output")).toHaveText("Saved");
	await w.locator(".session-open").first().click();
	await button("Open in middle").click();
	const right = w.locator(".companions");
	await right
		.getByRole("button", { name: "Coastal walks", exact: true })
		.click();
	await expect(w.locator(".cm-content")).toHaveCount(1);
	await right.locator(".cm-content").press("Control+z");
	await expect(right.locator(".cm-content")).not.toContainText(" dock");
	await right.locator(".page-heading").hover();
	await right
		.locator(".page-heading")
		.getByRole("button", { name: "Hold Coastal walks" })
		.click();
	await button("Conversations").click();
	await expect(w.locator(".held .cm-content")).toBeVisible();
	await w.locator(".held .cm-content").press("Control+End");
	await w.keyboard.insertText(" pier");
	await w.locator("#page-1").click();
	await expect(w.locator(".cm-content")).toHaveCount(1);
	await expect(d.body()).toContainText(" pier");
	await expect(w.locator("footer output")).toHaveText("Saved");
	await d.close();
	const next = await d.launch();
	await expect(next.locator(".held .cm-content")).toContainText(" pier");
	await d.close();
});

for (const volume of ["few", "many"])
	test(`Go to anything across spaces with ${volume} records`, async (t) => {
		const { d, win, button } = await seeDesktop(t, volume);
		await button("New space").click();
		const edit = win.getByRole("dialog");
		await edit.getByLabel("Name of the space").fill("Walking routes");
		await edit
			.getByRole("checkbox", { name: "Coastal walks", exact: true })
			.check();
		await edit.getByRole("button", { name: "Done" }).click();
		await win.locator("#page-1").click();
		const dialog = win.locator(".finder");
		const query = dialog.getByRole("textbox");
		await button("Go to anything (+)").click();
		await expect(dialog.locator(".hit-title")).toHaveText([
			"All of this computer",
			"Walking routes",
		]);
		await expect(dialog.locator(".hit-path")).toHaveCount(0);
		await query.fill("Coastal walks");
		await expect(dialog.locator(".hit-path")).toHaveCount(0);
		await query.fill("Distances");
		await expect(dialog.locator(".hit-path")).toHaveText(["Coastal walks"]);
		for (const width of [1440, 1120, 760]) {
			await d.resize(width, width === 1440 ? 900 : 760);
			await query.fill("");
			await d.shot(`${volume}-spaces-${width}`);
			await query.fill("walk");
			await expect(dialog.locator("strong")).toHaveText([
				"Spaces",
				"Conversations",
				"Nodes",
			]);
			await d.shot(`${volume}-jump-${width}`);
		}
		await query.fill("#11");
		await expect(dialog.locator(".highlight small")).toHaveText("#11");
		await query.press("Enter");
		await expect(win.locator(".document .read-log").last()).toContainText(
			"25 miles",
		);
		await expect(button("Walking routes")).toHaveAttribute(
			"aria-current",
			"true",
		);
		await button("Back").click();
		await expect(d.title()).toHaveValue("Coastal walks");
		await d.close();
	});
async function secondWindow(d) {
	await expect.poll(() => d.windows().length).toBe(2);

	const w = d.windows()[1];
	w.setDefaultTimeout(4000);
	w.on("pageerror", console.error);
	await expect(w.locator("[data-pages-loaded=true]")).toBeVisible();
	return w;
}
test("two windows share a node and restore independent places", async (t) => {
	const d = desktop(t);
	let a = await d.launch();
	await d.create();
	await d.title().fill("Northlight");
	await d.body().fill("First");
	await d.create();
	await d.title().fill("Seas");
	await d.saved();
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	const tab = (w, name) => w.getByRole("tab", { name, exact: true });
	const body = (w) => w.locator(".cm-content").first();
	const take = (w) => w.getByRole("button", { name: "Edit here" });
	await tab(b, "Seas").click();
	await expect(take(b)).toBeVisible();
	await d.body().fill("Tide");
	await expect(body(b)).toHaveText("Tide");
	await take(b).click();
	await expect(take(a)).toBeVisible();
	await body(b).press("Control+End");
	await b.keyboard.type(" tables");
	await expect(body(a)).toHaveText("Tide tables");
	await tab(a, "Northlight").click();
	await d.body().fill("On the coast");
	await d.saved();
	await d.shot("first");
	await d.windowShot(b, "second");
	await d.close();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(body(a)).toHaveText("On the coast");
	await expect(body(b)).toHaveText("Tide tables");
	await a.keyboard.press("Alt+ArrowLeft");
	await expect(take(a)).toBeVisible();
	await d.close();
});

test("two windows keep one live chat and one draft through takeover", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const a = await d.launch();
	const click = (w, name) =>
		w.getByRole("button", { name, exact: true }).click();
	await d.create();
	await d.title().fill("Voyage");
	await seedChat(a, "codex");
	await expect(a.locator(".session-open")).toBeVisible();
	const [thread] = daemon.threads.values();
	thread.status = { type: "active", activeFlags: [] };
	thread.turns = [
		{
			...assignmentTurn(crypto.randomUUID(), "Read this"),
			status: "inProgress",
			completedAt: null,
		},
	];
	daemon.stallResume = true;
	const joins = () =>
		daemon.calls.filter((c) => c.method === "thread/resume").length;
	await a.locator(".session-open").click();
	await expect.poll(joins).toBe(1);
	const draft = (w) => w.locator(".composer textarea");
	await draft(a).fill("First");
	await click(a, "Rig windows");
	const menu = a.locator(".window-menu");
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("button")).toHaveCount(1);
	expect((await menu.boundingBox()).width).toBeLessThan(300);
	expect(
		await menu.evaluate(
			(m) => getComputedStyle(m, "::backdrop").backgroundColor,
		),
	).toBe("rgba(0, 0, 0, 0)");
	await d.shot("window-menu");
	await a.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	await click(a, "Rig windows");
	await a.mouse.click(350, 150);
	await expect(menu).toBeHidden();
	await click(a, "Rig windows");
	await a.getByRole("button", { name: /New window/ }).click();
	const b = await secondWindow(d);
	await b.getByRole("tab", { name: "Voyage" }).click();
	await b.locator(".session-open").click();
	await expect(draft(b)).toHaveValue("First");
	await expect(draft(b)).not.toBeEditable();
	await b.locator(".composer .edit-here").click();
	await expect(draft(a)).not.toBeEditable();
	await draft(b).fill("Last words");
	await expect(draft(a)).toHaveValue("Last words");
	await d.windowShot(b, "chat");
	await click(a, "Journal");
	await expect(draft(a)).toHaveCount(0);
	assert.equal(joins(), 1);
	assert.ok(!daemon.left);
	await click(b, "Journal");
	await expect.poll(() => daemon.left).toBe(true);
	await d.close();
	const db = fixtureDatabase(d.database);
	try {
		assert.equal(db.prepare("SELECT text FROM draft").get().text, "Last words");
	} finally {
		db.close();
	}
});

test("two windows share spaces, names and closing tabs, then return to one", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "Island", "Cliffs", null]]);
	let a = await d.launch();
	const click = (w, name) =>
		w.getByRole("button", { name, exact: true }).click();
	await click(a, "New space");
	await a.getByLabel("Name of the space").fill("Coast");
	await a.getByRole("checkbox", { name: "Island", exact: true }).check();
	await click(a, "Done");
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	await expect(b.locator(".frame-brand")).toContainText("All of this computer");
	await click(b, "Coast");
	await b.getByRole("tab", { name: "Island" }).dblclick();
	await b.getByLabel("Tab name", { exact: true }).fill("Trip");
	await b.keyboard.press("Enter");
	await expect(a.getByRole("tab", { name: "Trip" })).toBeVisible();
	await b.getByRole("tab", { name: "Trip" }).click();
	await a.keyboard.press("Alt+w");
	await expect(b.getByRole("tab", { name: "Trip" })).toHaveCount(0);
	await expect(b.locator(".desk[aria-label=Conversations]")).toHaveAttribute(
		"aria-current",
		"true",
	);
	await click(b, "All of this computer");
	await b.keyboard.press("Control+Shift+n");
	await d.close();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(a.locator(".frame-brand")).toContainText("Coast");
	await expect(b.locator(".frame-brand")).toContainText("All of this computer");
	await click(a, "Rig windows");
	await click(a, "Use one window");
	await expect.poll(() => d.windows().length).toBe(1);
	await d.close();
	a = await d.launch();
	await expect(a.locator("[data-pages-loaded=true]")).toBeVisible();
	assert.equal(d.windows().length, 1);
	await d.close();
});

test("two windows veto a failed child save, then survive a crash and launcher drain", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Route", "Clear", null],
	]);
	let a = await d.launch();
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	await b.locator("#page-1").click();
	await b.getByRole("button", { name: "Edit here" }).click();
	const title = (w) => w.getByRole("textbox", { name: "Node title" });
	await (await d.native(b)).evaluate((w) => w.setSize(830, 620));
	await expect.poll(() => b.evaluate(() => innerWidth)).toBe(830);
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await title(b).fill("Keep this");
	await b.getByRole("button", { name: "Close window", exact: true }).click();
	await expect(a.getByRole("alert")).toContainText("save");
	await expect(title(b)).toHaveValue("Keep this");
	db.exec("DROP TRIGGER reject_save");
	await title(b).fill("Restored");
	await d.retry();
	await d.saved();
	await d.close();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(title(a)).toHaveValue("Restored");
	await expect(title(b)).toHaveValue("Restored");
	await expect.poll(() => b.evaluate(() => innerWidth)).toBe(830);
	await expect.poll(() => a.evaluate(() => innerWidth)).toBe(1120);
	await b.getByRole("button", { name: "Edit here" }).click();
	await title(b).fill("Before crash");
	await d.saved();
	await d.crash();
	a = await d.launch();
	b = await secondWindow(d);
	await expect(title(b)).toHaveValue("Before crash");
	const { instance } = d.probe();
	await d.close(() => assert.equal(d.probe(instance).status, "drained"));
});

test("two windows prune deleted history in a space left behind", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Island", "", null],
		[2, "b", "Bay", "", null],
	]);
	let a = await d.launch();
	const click = (w, name) =>
		w.getByRole("button", { name, exact: true }).click();
	await click(a, "New space");
	await a.getByLabel("Name of the space").fill("Coast");
	for (const name of ["Island", "Bay"])
		await a.getByRole("checkbox", { name, exact: true }).check();
	await click(a, "Done");
	await a.keyboard.press("Control+Shift+n");
	let b = await secondWindow(d);
	await click(b, "Coast");
	for (const w of [a, b]) {
		await w.locator("#page-1").click();
		await w.locator("#page-2").click();
		await click(w, "All of this computer");
	}
	await d.close();
	const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
	execFileSync(
		resolve("target/debug/rig"),
		[
			"node",
			"delete",
			"1",
			"--tree-version",
			String(tree.treeVersion),
			"--profile",
			d.profile,
		],
		{ env: { HOME: d.home } },
	);
	a = await d.launch();
	b = await secondWindow(d);
	for (const w of [a, b]) {
		await click(w, "Coast");
		await w.keyboard.press("Alt+ArrowLeft");
		await expect(w.locator(".desk[aria-label=Conversations]")).toHaveAttribute(
			"aria-current",
			"true",
			{ timeout: 900 },
		);
	}
	await d.close();
});

test("two windows keep separate Codex launch previews", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const a = await d.launch();
	await d.create();
	await d.title().fill("Island");
	await d.create();
	await d.title().fill("Bay");
	await d.saved();
	await a.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.locator("#page-1").click();
	const button = (w, name) => w.getByRole("button", { name, exact: true });
	for (const w of [a, b]) {
		await button(w, "All conversations").click();
		await button(w, "+ New").click();
		await button(w, "New Codex").click();
		await expect(button(w, "Start Codex")).toBeEnabled();
	}
	for (const w of [a, b]) {
		await button(w, "Start Codex").click();
		await expect(w.locator(".session-open").last()).toBeVisible({
			timeout: 2000,
		});
		await expect(w.locator(".conversation-notice")).toHaveCount(0);
	}
	assert.equal(daemon.threads.size, 2);
	await d.close();
});

test("two windows let the reader scroll and copy without editing", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Coast", "Watch the tide\n".repeat(120), null],
	]);
	const a = await d.launch();
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.locator("#page-1").click();
	const top = (w) => w.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	await b.locator(".cm-scroller").hover({ timeout: 1000 });
	await b.mouse.wheel(0, 420);
	await expect.poll(() => top(b), { timeout: 1000 }).toBeGreaterThan(0);
	assert.equal(await top(a), 0);
	await b.locator(".cm-line").filter({ hasText: "Watch" }).nth(25).dblclick();
	await expect
		.poll(() => b.evaluate(() => getSelection().toString().length))
		.toBeGreaterThan(0);
	await b.keyboard.type("lost");
	await expect(b.locator(".cm-content")).not.toContainText("lost");
	await d.close();
});

test("two windows returning to one during a close veto leaves no blank child", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [[1, "a", "Tide", "", null]]);
	const a = await d.launch();
	await a.locator("#page-1").click();
	await a.keyboard.press("Control+Shift+n");
	await secondWindow(d);
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await d.title().fill("Keep");
	await a.getByRole("button", { name: "Rig windows" }).click();
	await (await d.native(a)).evaluate((w) => {
		const contents = w.webContents;
		const send = contents.send.bind(contents);
		contents.send = (channel, ...args) => {
			if (channel !== "close") return send(channel, ...args);
			contents.send = send;
			void contents
				.executeJavaScript(
					'document.querySelector(".window-menu button:nth-child(2)").click()',
				)
				.then(() => send(channel, ...args));
		};
		w.close();
	});
	await expect(a.getByRole("alert")).toContainText("save");
	await expect.poll(() => d.windows().length, { timeout: 1200 }).toBe(1);
	db.exec("DROP TRIGGER reject_save");
	await d.retry();
	await d.saved();
	await d.close();
});

for (const size of [3, 97])
	test(`All searches stored replies and former nodes with ${size} conversations`, async (t) => {
		const d = desktop(t);
		const db = seedTree(t, d.profile, d.database, [
			[1, "a", "New kitchen", "", null],
			[2, "b", "Lighting", "", null],
			[3, "c", "Old garden", "", null, 3, 1],
		]);
		const examples = [
			[
				"Island dimensions",
				"The island leaves a clear path to the garden door.",
			],
			["Cabinet fronts", "The carpenter can deliver the oak fronts on Friday."],
			[
				"Pendant lights",
				"Two warm lights go above the counter. The electrician has the sketches.",
			],
			["Garden gate", "The gate opens away from the street."],
			["Wall colour", "The lighter blue matches the floor tiles."],
			["New extractor", "We need a quieter fan for the open kitchen."],
			["Floor samples", "The stone sample is ready for collection."],
			["Final estimate", "The quote includes fitting and delivery."],
		];
		const now = Math.floor(Date.now() / 1000);
		for (let i = 0; i < size; i++) {
			const id = crypto.randomUUID();
			const [name, text] = examples[i % examples.length];
			db.prepare(
				"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
			).run(id, crypto.randomUUID());
			db.prepare("INSERT INTO links(rig,node) VALUES(?,?)").run(
				id,
				i === 1 ? 3 : (i % 2) + 1,
			);
			db.prepare("INSERT INTO conversation_names VALUES(?,?)").run(
				id,
				i < 8 ? name : `${name} · ${1 + Math.floor(i / 8)}`,
			);
			const at =
				i === 2 ? now : i === 1 ? now - 55 * 86400 : now - 3600 - i * 86400;
			const turn = crypto.randomUUID().replace(/^(.{14})./, "$17");
			db.prepare(
				"INSERT INTO see(rig,turn,phase,line,baseline) VALUES(?,?,?,?,?)",
			).run(
				id,
				turn,
				JSON.stringify({ Completed: at }),
				JSON.stringify({ kind: "reply", text }),
				turn,
			);
		}
		const w = await d.launch();
		const click = (name) =>
			w.getByRole("button", { name, exact: true }).click();
		await click("All conversations");
		const rows = w.locator(".directory .session-open");
		await expect(rows).toHaveCount(size);
		await expect(rows.first()).toContainText("Pendant lights");
		const find = w.getByRole("searchbox", { name: "Find a conversation" });
		for (const width of [1320, 900, 560]) {
			await d.resize(width, width === 560 ? 550 : 780);
			await expect(rows.first()).toBeInViewport();
			await d.shot(`all-${size}-${width}`);
			assert.equal(
				await w
					.locator(".directory")
					.evaluate((el) => el.scrollWidth <= el.clientWidth),
				true,
			);
		}
		await d.resize(1120, 760);
		await find.fill("old garden carpenter");
		await expect(rows).toHaveCount(1);
		await expect(rows.locator("mark")).toHaveText([
			"Old",
			"garden",
			"carpenter",
		]);
		await rows.click({ button: "right" });
		await expect(
			w.getByRole("button", { name: "Check", exact: true }),
		).toBeVisible();
		await expect(
			w.getByRole("button", { name: "Open in Herdr ↗" }),
		).toBeVisible();
		await w.keyboard.press("Escape");
		await find.fill("pndnt #3");
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText("Pendant lights");
		await rows.click();
		await click("Close conversation");
		await expect(find).toHaveValue("pndnt #3");
		await find.fill("");
		await w.getByText("Any date", { exact: true }).click();
		await d.shot("any-date");
		await w.getByLabel("Through").fill("2000-01-01");
		await expect(
			w.getByRole("button", { name: "Through 2000-01-01" }),
		).toBeVisible();
		await expect(rows).toHaveCount(0);
		await click("Clear dates");
		await w.keyboard.press("Escape");
		await click("+ New");
		await expect(
			w.getByRole("button", { name: "New Codex", exact: true }),
		).toBeInViewport();
		await d.shot("new-menu");
		await w.keyboard.press("Escape");
		await click("New space");
		await w.getByLabel("Name of the space").fill("Lights");
		await w.getByRole("checkbox", { name: "New kitchen", exact: true }).check();
		await click("Done");
		await click("All conversations");
		await expect(rows.first()).toContainText("New kitchen");
		await find.fill("old garden carpenter");
		await expect(rows).toHaveCount(0);
		await click("Search everywhere");
		await expect(rows.filter({ hasText: "Old garden" })).toHaveCount(1);
		await click("Search in Lights");
		await expect(rows).toHaveCount(0);
		await d.close();
	});

test("All distinguishes matching names by parent through deletion", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Kitchen", "", null],
		[2, "b", "Garage", "", null],
		[3, "c", "Lighting", "", 1],
		[4, "d", "Lighting", "", 2],
	]);
	for (const i of [1, 2]) {
		const id = crypto.randomUUID();
		db.prepare(
			"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
		).run(id, crypto.randomUUID());
		db.prepare("INSERT INTO links(rig,node) VALUES(?,?)").run(id, i + 2);
		db.prepare("INSERT INTO conversation_names VALUES(?,'Estimate')").run(id);
		const turn = crypto.randomUUID().replace(/^(.{14})./, "$17");
		const at = new Date(2026, 9, i, 0, 0, 1).getTime() / 1000;
		db.prepare("INSERT INTO see(rig,turn,phase,baseline) VALUES(?,?,?,?)").run(
			id,
			turn,
			JSON.stringify({ Completed: at }),
			turn,
		);
	}
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	const rows = w.locator(".directory .session-open");
	await click("All conversations");
	await expect(rows).toHaveText([/Garage › Lighting/, /Kitchen › Lighting/]);
	await w.getByText("Any date", { exact: true }).click();
	await w.getByLabel("From", { exact: true }).fill("2026-10-02");
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText("#2");
	for (const field of ["From", "Through"])
		await w.getByLabel(field, { exact: true }).fill("2026-10-01");
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText("#1");
	const find = w.getByRole("searchbox", { name: "Find a conversation" });
	await find.fill("kitchen");
	await expect(rows.locator("mark")).toHaveText("Kitchen");
	await rows.click();
	await expect(w.locator(".chat-bar")).toContainText("#1");
	await click("Close conversation");
	await w.locator("#page-1").press("Delete");
	await confirmDelete(w);
	await click("All conversations");
	await find.fill("kitchen");
	await expect(rows).toContainText("Kitchen › Lighting · Put away");
	await rows.click();
	await expect(w.locator(".chat-bar")).toContainText("#1");
	await d.close();
});

test("Journal interleaves saved facts and notes, jumps across pages and reports a missing turn", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const w = await d.launch();
	const button = (name) => w.getByRole("button", { name, exact: true });
	await d.create();
	await d.title().fill("First island");
	await d.create();
	await d.title().fill("Island guide");
	await seedChat(w, "codex");
	await expect(w.locator(".session-open")).toBeVisible();
	const [thread] = daemon.threads.values();
	const turns = Array.from({ length: 26 }, (_, i) => ({
		id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
		status: "completed",
		startedAt: 10 + i * 2,
		completedAt: 11 + i * 2,
		items: [
			{
				type: "agentMessage",
				phase: "final_answer",
				text:
					i === 0
						? "The tide turns at noon."
						: i === 24
							? "A long line on the map.\n\n".repeat(125)
							: `Checkpoint ${i} along the coastal path`,
			},
		],
	}));
	thread.turns = turns;
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	const { rig } = db.prepare("SELECT rig FROM conversations").get();
	const prior = new Date();
	prior.setDate(prior.getDate() - 2);
	const at = prior.setHours(12, 0, 0, 0) / 1000;
	db.prepare(
		"INSERT INTO links(rig,node,initial,opened,first_turn,ended,last_turn) VALUES(?,1,0,?,?,?,?)",
	).run(rig, at * 1000, turns[0].id, at * 1000 + 1, turns[0].id);
	db.prepare("INSERT INTO journal VALUES(?,?,0,1,?,?,?, ?,?)").run(
		rig,
		thread.id,
		turns[0].id,
		turns[0].id,
		"fixture",
		(at + 2) * 1000,
		"Take the inland road after lunch.",
	);
	db.prepare(
		"INSERT INTO team_stop(subject,turn,reason,at,words) VALUES(1,?,'Finished',?,?)",
	).run(turns[0].id, at, turns[0].items[0].text);
	const add = (time, ...events) =>
		db
			.prepare(
				"INSERT INTO see_history(rig,at,actor,cause,events) VALUES(?,?,'Rig','Observed',?)",
			)
			.run(rig, at + time, JSON.stringify(events));
	add(1, { event: "Cut", turn: turns[1].id });
	add(
		3,
		{ event: "Resumed", turn: turns[2].id },
		{ event: "Interrupted", turn: turns[2].id },
	);
	add(4, { event: "Done", turn: turns[25].id });
	add(5, { event: "Undone", turn: turns[25].id });
	add(6, { event: "Cut", turn: crypto.randomUUID() });
	await w.locator(".session-open").click();
	await expect(
		w.getByText("Checkpoint 25 along the coastal path"),
	).toBeVisible();
	await button("Journal").click();
	const feed = w.locator(".timeline");
	await expect(feed.locator(".see-event strong,.journal-entry p")).toHaveText([
		"Cut off",
		"Undone",
		"Done by you",
		"Interrupted by you",
		"Resumed",
		"Take the inland road after lunch.",
		"Cut off",
		"Finished",
	]);
	await expect(feed.locator("h3")).toHaveCount(2);
	await d.shot("journal-facts");
	// Two windows have independent ranges. A jump needs a fresh head, while
	// the other window has already asked for the page before it.
	await w.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.getByRole("tab", { name: "Island guide" }).click();
	await b.locator(".session-open").click();
	await expect(
		b.getByText("Checkpoint 25 along the coastal path"),
	).toBeInViewport();
	daemon.hold = thread.id;
	await b.locator(".read-log").evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect.poll(() => typeof daemon.release).toBe("function");
	await feed.getByText("Done by you").click();
	await expect(w.getByText(/Finding this turn/)).toBeVisible();
	daemon.hold = null;
	daemon.release();
	await expect(w.locator(".read-entry:focus")).toContainText("Checkpoint 25");
	await expect(b.getByText("Checkpoint 13 along the coastal path")).toHaveCount(
		1,
	);
	await button("Journal").click();
	await feed.getByText("The tide turns at noon.").click();
	await expect(w.getByText("The tide turns at noon.")).toBeInViewport();
	await expect(w.locator(".read-entry:focus")).toContainText(
		"The tide turns at noon.",
	);
	await button("Journal").click();
	await feed.getByText("Cut off").first().click();
	await expect(w.getByText(/This turn is unavailable/)).toBeVisible();
	await w.getByRole("tab", { name: "First island" }).click();
	if (await w.locator(".older button").count())
		await w.locator(".older button").click();
	await w.locator(".here .session-open").click();
	await expect(w.locator("button.work-event:focus")).toContainText(
		"First island",
	);
	await w.locator("button.work-event:focus").click();
	await expect(w.locator(".read-entry:focus")).toContainText(
		"The tide turns at noon.",
	);
	assert.equal(
		daemon.calls.some((c) =>
			["turn/start", "thread/resume"].includes(c.method),
		),
		false,
	);
	await d.close();
});

test("Working nodes keep overlapping stretches, return visits and a worker journal", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Sea routes", "", null],
		[2, "b", "Lamps", "", null],
	]);
	const rig = crypto.randomUUID(),
		worker = crypto.randomUUID(),
		letter = crypto.randomUUID();
	const turn = "019abc00-0000-7000-8000-000000000001";
	const at = Date.now() - 10000;
	for (const [key, name] of [
		[rig, "Coast guide"],
		[worker, "Survey"],
	]) {
		db.prepare(
			"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
		).run(key, key);
		db.prepare("INSERT INTO conversation_names VALUES(?,?)").run(key, name);
		db.prepare("INSERT INTO journal VALUES(?,?,0,1,?,?,?, ?,?)").run(
			key,
			key,
			turn,
			turn,
			"fixture",
			at + 2,
			key === worker
				? "The crossing takes an hour."
				: "Allow an hour for the crossing.",
		);
	}
	db.prepare(
		"INSERT INTO links(rig,node,opened,first_turn,ended,last_turn) VALUES(?,1,?,?,?,?)",
	).run(rig, at - 10, turn, at - 5, turn);
	db.prepare(
		"INSERT INTO links(rig,node,initial,opened,first_turn) VALUES(?,1,0,?,?)",
	).run(rig, at, turn);
	db.prepare("INSERT INTO see(rig,turn,phase,baseline) VALUES(?,?,?,?)").run(
		rig,
		turn,
		JSON.stringify({ Completed: Math.floor(at / 1000) }),
		turn,
	);
	const request = db.prepare("INSERT INTO team_request VALUES(?,1,?,?,?,?)");
	request.run(
		worker,
		turn,
		at + 1,
		JSON.stringify({ New: { why: "Time the ferry", name: "Survey" } }),
		"{}",
	);
	request.run(letter, turn, at + 3, "{}", "{}");
	db.prepare(
		"INSERT INTO team_mail(request,sender,recipient,created,why,words,seen) VALUES(?,1,2,?,'Confirm the start','Please check the east pier.',1)",
	).run(letter, at + 3);
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await click("All conversations");
	await w.locator(".session-open").filter({ hasText: "Coast guide" }).click();
	await click("Working nodes");
	await click("Work on Lamps");
	await expect(
		w.getByRole("button", { name: "End link to Lamps" }),
	).toBeVisible();
	const picker = w.getByRole("dialog", { name: "Working nodes" });
	await expect(picker).toBeInViewport({ ratio: 1 });
	assert.ok(
		await picker.evaluate(
			(el) =>
				Math.abs(
					el.getBoundingClientRect().x * 2 + el.offsetWidth - innerWidth,
				) < 2,
		),
	);
	await d.shot("work-nodes");
	await click("End link to Sea routes");
	await expect(
		w.getByRole("button", { name: "Work on Sea routes" }),
	).toBeVisible();
	await click("Done");
	await click("Journal");
	const row = (kind) =>
		w.locator(".work-action summary").filter({ hasText: kind });
	await row("Started Survey").click();
	await expect(w.getByText("The crossing takes an hour.")).toBeVisible();
	await row("Told Survey").click();
	await expect(w.getByText("Please check the east pier.")).toBeVisible();
	const unknown = w
		.locator("div.work-event")
		.filter({ hasText: "Left Sea routes #1" });
	await expect(unknown).toHaveAttribute("title", /no recorded turn/);
	await expect(unknown.locator("time")).toHaveAttribute("title", /\d{4}/);
	await expect(unknown.locator(".reference > svg")).toBeVisible();
	await row("Started Survey").hover();
	await expect(
		w.getByRole("button", { name: "Open worker journal" }),
	).toBeVisible();
	await expect(w.locator(".work-line:hover .action-tools")).toHaveCSS(
		"opacity",
		"1",
	);
	await d.shot("work-journal");
	await d.resize(560, 520);
	await expect(unknown).toBeInViewport();
	await d.shot("work-narrow");
	await d.resize(1120, 760);
	await w.locator("#page-1").click();
	await expect(w.locator(".here .session-open")).toHaveCount(0);
	if (await w.locator(".older button").count())
		await w.locator(".older button").click();
	await expect(w.locator(".here .session-open .db-badge")).toBeVisible();
	await d.shot("work-older");
	await click("History");
	await w.locator(".history-notes summary").click();
	await expect(w.locator(".history-notes")).toContainText(
		"Allow an hour for the crossing.",
	);
	await d.shot("work-history");
	await w.keyboard.press("Escape");
	await w.locator(".here .session-open").click();
	await expect(unknown).toBeFocused();
	await click("Working nodes");
	await click("Work on Sea routes");
	await expect(
		w.getByRole("button", { name: "End link to Sea routes" }),
	).toBeVisible();
	await click("Done");
	await d.close();
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM links WHERE rig=?").get(rig).n,
		4,
	);
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM current_links WHERE rig=?").get(rig)
			.n,
		2,
	);
});

for (const count of [4, 35])
	test(`Workspaces with ${count} folders show open work first and preserve node and chat links`, async (t) => {
		const d = desktop(t);
		const db = seedTree(t, d.profile, d.database, [
			[1, "harbour", "Harbour guide", "Plan a route along the coast.", null],
			[2, "cloud", "Cloud atlas", "", null],
		]);
		const chats = [crypto.randomUUID(), crypto.randomUUID()];
		for (const [i, rig] of chats.entries()) {
			db.prepare(
				"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
			).run(rig, rig);
			db.prepare("INSERT INTO conversation_names VALUES(?,?)").run(
				rig,
				i ? "Survey" : "Coast guide",
			);
			db.prepare(
				"INSERT INTO links(rig,node,first_turn) VALUES(?,1,'019abc00-0000-7000-8000-000000000001')",
			).run(rig);
		}
		const names = [
			"routes",
			"tide-tables",
			"guide",
			"guide",
			"map",
			"print",
			"illustrations",
			"guide-index",
		];
		const roots = Array.from({ length: count }, (_, i) => {
			const repo = i % 2 ? "atlas" : "harbour";
			const path = `/projects/${repo}/${names[i] ?? `crossing-${i}`}`;
			const info = {
				repo,
				dirty: i === 0 || (i > 4 && i % 5 === 0),
				merged: i === 3 || (i > 4 && i % 2 === 0),
				branch: `topic/${path.split("/").at(-1)}`,
			};
			db.prepare("INSERT INTO folder_state VALUES(?,?,?)").run(
				path,
				Math.floor(Date.now() / 1000),
				i === 2 ? null : JSON.stringify(info),
			);
			return path;
		});
		for (const [i, key] of chats.entries()) {
			const turn = "019abc00-0000-7000-8000-000000000001";
			db.prepare("INSERT INTO folder_scan VALUES(?,?,?,1,1)").run(
				key,
				key,
				turn,
			);
			for (const path of i ? roots.slice(0, 1) : roots)
				db.prepare("INSERT INTO folder_use VALUES(?,?,?,?,?)").run(
					key,
					key,
					turn,
					path,
					path,
				);
		}
		const w = await d.launch();
		const region = w.getByRole("region", { name: "Workspaces" });
		const list = region.locator(".folder-list");
		await expect(list).toHaveCount(0);
		await region.getByRole("button", { name: "Show Workspaces" }).click();
		await expect(list.locator(".folder-row").first()).toHaveAttribute(
			"title",
			/Uncommitted/,
		);
		await expect(
			list.locator(".folder-row").filter({ hasText: "harbour / guide" }),
		).toHaveAttribute("title", /Unavailable/);
		await list.locator("summary").click();
		await expect(
			list.locator(".folder-row").filter({ hasText: "atlas / guide" }),
		).toBeVisible();
		await list.locator("summary").click();
		if (count === 35) {
			await region.locator(".rail-items").evaluate((el) => (el.scrollTop = 0));
			await region.locator(".rail-items").hover();
			await w.mouse.wheel(0, 4000);
			await expect(list.locator("summary")).toBeInViewport();
		}
		await region.locator(".rail-items").evaluate((el) => (el.scrollTop = 0));
		await w.locator("#page-1").click();
		const chip = w
			.locator(".here > .folder-chips .folder-chip")
			.filter({ hasText: "routes" });
		const chips = w.locator(".here > .folder-chips");
		await expect(chips.locator(".folder-chip").first()).toBeVisible();
		await expect(chips).not.toContainText("atlas / guide");
		const n = await chips.locator(".folder-chip").count();
		await expect(region.locator(".rail-title small")).toHaveText(String(n));
		for (const width of [1440, 900, 560]) {
			await d.resize(width, width === 560 ? 640 : 880);
			await expect(region).toBeInViewport();
			await expect
				.poll(() => w.evaluate(() => document.body.scrollWidth <= innerWidth))
				.toBe(true);
			await expect
				.poll(() => chips.evaluate((el) => el.scrollWidth <= el.clientWidth))
				.toBe(true);
			if (width === 560) {
				await w.locator("#page-1").hover();
				await expect(
					w.getByRole("button", { name: "More actions for Harbour guide" }),
				).toBeVisible();
			}
			await d.shot(`folders-${count}-${width}`);
		}
		await d.resize(1120, 760);
		if (count === 35) {
			await chips.locator(".folder-more").click();
			const popup = w.getByRole("dialog", { name: "Open workspaces" });
			await expect(popup.locator(".folder-row")).toHaveCount(n);
			await popup.locator(".folder-row").filter({ hasText: "routes" }).click();
		} else await chip.click();
		const card = w.getByRole("dialog", { name: "routes" });
		await expect(card.locator(".folder-user")).toHaveCount(2);
		await expect(card).toContainText("topic/routes");
		await expect(card).toContainText("Not merged into main");
		await d.shot("folder-card");
		await card.getByRole("button", { name: "Copy path" }).click();
		await expect(card.locator("output")).toHaveText("Copied");
		const copied = await d.evaluateHandle(({ clipboard }) =>
			clipboard.readText(),
		);
		assert.equal(await copied.jsonValue(), roots[0]);
		await w.keyboard.press("Escape");
		if (count === 35) await w.keyboard.press("Escape");
		await w.locator(".session-open").first().click();
		if (count === 35) {
			await w.locator(".chat .folder-more").click();
			await w
				.getByRole("dialog", { name: "Open workspaces" })
				.locator(".folder-row")
				.filter({ hasText: "routes" })
				.click();
		} else
			await w
				.locator(".chat .folder-chip")
				.filter({ hasText: "routes" })
				.click();
		await expect(card).toBeVisible();
		await w.keyboard.press("Escape");
		await d.close();
	});

for (const catchup of [false, true])
	test(
		catchup
			? "Workspaces finds the oldest of 13 new turns without reading unrelated history"
			: "Workspaces reads old commands only on expansion and retries only unresolved paths",
		async (t) => {
			const d = desktop(t),
				daemon = await sharedDaemon(t, d.home);
			const db = seedTree(t, d.profile, d.database, []);
			await stopTrial(d.profile, "SIGKILL");
			const rig = crypto.randomUUID(),
				id = crypto.randomUUID(),
				root = join(d.home, ".codex"),
				cwd = join(d.profile, "conversations", rig);
			mkdirSync(cwd, { recursive: true });
			const path = join(
				root,
				"sessions",
				`rollout-2026-01-02T03-04-05-${id}.jsonl`,
			);
			writeFileSync(path, "{}");
			const repo = join(d.home, "atlas"),
				second = join(d.home, "tracks");
			execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", repo], {
				env: { HOME: d.home },
			});
			mkdirSync(join(repo, "notes"));
			writeFileSync(join(repo, "notes", "todo"), "Draft");
			const turn = assignmentTurn(crypto.randomUUID(), "Read");
			turn.startedAt = 4;
			for (const dir of [join(repo, "notes"), repo, cwd, d.home, second])
				turn.items.push({
					type: "commandExecution",
					cwd: dir,
					status: "completed",
					command: "pwd",
				});
			daemon.threads.set(id, {
				id,
				sessionId: id,
				path,
				ephemeral: false,
				cwd,
				status: { type: "idle" },
				turns: [turn],
			});
			db.prepare(
				"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,?,'codex',?,?,'Local')",
			).run(rig, `conversations/${rig}`, root, id);
			if (catchup) {
				const thread = daemon.threads.get(id);
				thread.turns = [
					assignmentTurn(crypto.randomUUID(), "Baseline"),
					turn,
					...Array.from({ length: 12 }, () =>
						assignmentTurn(crypto.randomUUID(), "Another"),
					),
				];
				for (const [i, t] of thread.turns.entries()) {
					t.id = `01951395-4217-7000-8000-${String(i).padStart(12, "0")}`;
					t.startedAt = i * 2 + 1;
					t.completedAt = t.startedAt + 1;
				}
				db.prepare("INSERT INTO see(rig,turn,phase) VALUES(?,?,?)").run(
					rig,
					thread.turns[0].id,
					JSON.stringify({ Completed: 2 }),
				);
			}
			fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
			const w = await d.launch();
			await expect
				.poll(() => db.prepare("SELECT turn FROM see").get()?.turn, {
					timeout: 15000,
				})
				.toBe(daemon.threads.get(id).turns.at(-1).id);
			const reads = () =>
				daemon.calls.filter((c) => c.method === "thread/items/list").length;
			if (catchup) {
				await expect
					.poll(
						() =>
							db
								.prepare("SELECT path FROM folder_state WHERE info IS NOT NULL")
								.get()?.path,
						{ timeout: 15000 },
					)
					.toBe(repo);
				assert.equal(reads(), 13);
				await d.close();
				return;
			}
			assert.equal(reads(), 0);
			const open = w.getByRole("button", { name: "Show Workspaces" });
			await open.click();
			const row = w.locator(".folder-row").filter({ hasText: "atlas" });
			const other = w.locator(".folder-row").filter({ hasText: "tracks" });
			await expect(row).toHaveAttribute("title", /Uncommitted/);
			await expect(other).toHaveAttribute("title", /Unavailable/);
			await expect(w.locator(".folder-row")).toHaveCount(2);
			assert.equal(reads(), 1);
			await w.getByRole("button", { name: "Hide Workspaces" }).click();
			await d.close();
			await stopTrial(d.profile, "SIGKILL");
			renameSync(repo, join(d.home, "moved"));
			for (const path of [second, d.home])
				execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", path], {
					env: { HOME: d.home },
				});
			mkdirSync(repo);
			writeFileSync(join(second, "draft"), "Draft");
			fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
			const again = await d.launch();
			await again.getByRole("button", { name: "Show Workspaces" }).click();
			await expect(
				again.locator(".folder-row").filter({ hasText: "atlas" }),
			).toHaveAttribute("title", /Unavailable/);
			await expect(
				again.locator(".folder-row").filter({ hasText: "tracks" }),
			).toHaveAttribute("title", /Uncommitted/);
			assert.equal(reads(), 1);
			assert.equal(
				daemon.calls.filter((c) => c.method === "thread/resume").length,
				0,
			);
			await d.close();
		},
	);

test("Chat opens a 96,000 item history and restores a line on restart", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let win = await d.launch();
	await d.create();
	await seedChat(win, "codex");
	await win.locator(".session-open").waitFor();
	const [thread] = daemon.threads.values();
	// Metadata reads omit items. Only thread/items/list or read can return them.
	thread.turns = Array.from({ length: 12 }, (_, turn) => {
		const header = assignmentTurn(crypto.randomUUID(), "");
		const items = Array.from({ length: 8000 }, (_, i) => ({
			type: "agentMessage",
			text: `Marker ${turn} / ${i} along the path.`,
		}));
		return Object.defineProperty(header, "items", {
			value: items,
			enumerable: false,
		});
	});
	const read = [];
	daemon.beforeItems = (p) => {
		// Folder indexing also runs at startup. Its complete-turn scan
		// reads 64 items ascending and never uses an item anchor.
		if (
			p.limit === 64 &&
			p.sortDirection === "asc" &&
			p.cursor?.type !== "item"
		)
			return;
		if (p.turnId && p.deferOutput) read.push(p);
	};
	const paint = async (selector, id) =>
		win.evaluate(
			async ({ selector, id }) => {
				const start = performance.now();
				document.querySelector(selector).click();
				while (!document.querySelector(`[data-moment="${id}"]`)) {
					if (performance.now() - start > 3000)
						throw Error("Transcript unavailable");
					await new Promise(requestAnimationFrame);
				}
				document.querySelector(".read-log").getBoundingClientRect();
				return Math.round(performance.now() - start);
			},
			{ selector, id },
		);
	const first = await paint(".session-open", 7999);
	const line = () => win.locator('[data-moment="7976"]');
	const y = (el) =>
		el.getBoundingClientRect().top -
		el.closest(".read-log").getBoundingClientRect().top;
	await line().evaluate((el) => {
		el.scrollIntoView();
		const log = el.closest(".read-log");
		log.scrollTop += 7;
		// Notify the reader in the same task as this scripted move. Otherwise
		// a render can follow the tail before Chromium dispatches scroll.
		log.dispatchEvent(new Event("scroll"));
	});
	await expect.poll(() => line().evaluate(y)).toBeCloseTo(-7, 0);
	await win
		.getByRole("button", { name: "Close conversation", exact: true })
		.click();
	const back = await paint(".session-open", 7976);
	assert.ok(Math.abs((await line().evaluate(y)) + 7) < 1);
	assert.equal(read.filter((p) => !p.cursor).length, 1);
	assert.equal(read[0].limit, 48);
	await d.close();
	read.length = 0;
	win = await d.launch();
	await win.getByRole("tab").first().waitFor();
	const restart = await paint('[role="tab"]', 7976);
	assert.ok(Math.abs((await line().evaluate(y)) + 7) < 1);
	assert.deepEqual(
		read
			.slice(0, 3)
			.map((p) => [p.sortDirection, p.limit, p.cursor?.itemId ?? p.itemIds]),
		[
			["desc", 24, "7976"],
			["asc", 24, "7976"],
			[undefined, undefined, ["7976"]],
		],
	);
	console.log("96k items, ms", { first, back, restart });
	await d.close();
});

test("node Send preserves the editor and gives Codex one first assignment", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const queue = [];
	daemon.add = (params, reply) => {
		const queuedSubmission = { ...params, id: "first" };
		queue.push(queuedSubmission);
		daemon.queue = queue;
		reply({ queuedSubmission });
	};
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	await d.create();
	await d.title().fill("North shore");
	await win.locator("#page-1").hover();
	await win.getByRole("button", { name: "Add child to North shore" }).click();
	await expect(d.title()).toBeFocused();
	await d.title().fill("Crossing");
	await d.body().fill("Note body stays private until read");
	const words = "Check the ferry times for the morning.\nInclude Friday.";
	const start = win.locator("form.node-start");
	await expect(start.locator("button")).toBeDisabled();
	const folder = join(d.profile, "nodes");
	mkdirSync(folder, { recursive: true });
	chmodSync(folder, 0o500);
	try {
		await writeOnNode(win, words);
		await expect(start.locator("[role=status]")).toContainText(
			"Cannot prepare the node folder",
		);
		await expect(start.locator("textarea")).toHaveValue(words);
		assert.equal(daemon.threads.size, 0);
	} finally {
		chmodSync(folder, 0o700);
	}
	await writeOnNode(win, words);
	await expect(win.locator(".started-on")).toHaveText(
		"Started on: Crossing #2",
	);
	await expect(d.title()).toHaveValue("Crossing");
	await expect(start.locator("textarea")).toHaveValue("");
	await expect(win.locator(".here .reference bdi").first()).toHaveText(
		"Check the ferry times for the",
	);
	await expect.poll(() => queue.length, { timeout: 14000 }).toBe(1);
	assert.deepEqual(queue[0].input, [{ type: "text", text: words }]);
	const instructions = daemon.calls.find(
		(c) => c.method === "thread/resume" && c.params.developerInstructions,
	).params.developerInstructions;
	assert.ok(instructions.includes('["North shore","Crossing"]'));
	assert.ok(instructions.includes(join(d.profile, "nodes/2")));
	assert.ok(existsSync(join(d.profile, "nodes/2")));
	assert.match(instructions, /page read 2 --profile/);
	assert.doesNotMatch(JSON.stringify(daemon.calls), /Note body stays private/);
	const db = fixtureDatabase(d.database);
	const { rig } = db.prepare("SELECT rig FROM conversations").get();
	db.close();
	assert.ok(instructions.includes(rig));
	const again = await win.evaluate((r) => window.pages.conversation(r), {
		page: 2,
		action: "write",
		key: rig,
		text: words,
		acknowledged: [],
	});
	assert.equal(again.rows.length, 1);
	assert.equal(daemon.threads.size, 1);
	assert.equal(queue.length, 1);
	await expect(win.locator(".here .activity")).toHaveText("Starting");
	await expect(win.locator(".rail-chat")).toContainText("Check the ferry");
	await expect(
		win.locator('.here .chat textarea[aria-label="Message"]'),
	).toHaveAttribute("placeholder", "Write to Codex");
	await d.shot("first-letter");
	await win.getByRole("button", { name: "Conversations", exact: true }).click();
	await expect(win.locator(".db-row[data-id='1']")).toHaveAttribute(
		"data-reason",
		"Starting",
	);
	await win.getByRole("button", { name: "Nodes", exact: true }).first().click();
	await expect(win.locator(".node-people")).toContainText("Check the ferry");
	await d.close();
	const againWin = await d.launch();
	await againWin.locator("#page-2").click();
	await expect(againWin.locator("form.node-start textarea")).toHaveValue("");
	assert.equal(queue.length, 1);
	await d.close();
});

test("a node start survives editor takeover and a lost reply", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	const a = await d.launch();
	await d.create();
	await d.title().fill("Pier");
	await d.saved();
	await a.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.getByRole("tab", { name: "Pier", exact: true }).click();
	const take = (w) => w.getByRole("button", { name: "Edit here" });
	const field = (w) => w.locator(".node-start textarea");
	const gate = Promise.withResolvers();
	daemon.holdStart = gate.resolve;
	await writeOnNode(a, "Check the schedule");
	const lose = await gate.promise;
	await expect(a.locator(".rail-chat .rail-row")).toContainText("Starting");
	await take(b).click();
	await expect(field(b)).toHaveValue("Check the schedule");
	await expect(field(b)).not.toBeEditable();
	await take(a).click();
	await expect(field(a)).not.toBeEditable();
	lose();
	await expect(field(a)).toBeEditable();
	await expect(field(a)).toHaveValue("Check the schedule");
	await expect(a.locator("form.node-start")).toContainText(
		"Codex launch uncertain",
	);
	assert.equal(daemon.threads.size, 1);
	await d.close();
});

test("retry of a node assignment restores the original node on a fresh connection", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	await d.create();
	await d.title().fill("Pier");
	const tries = [];
	daemon.add = (params, reply, drop) => {
		tries.push(params);
		if (tries.length === 1) return drop();
		reply({ queuedSubmission: { ...params, id: "restored" } });
	};
	await writeOnNode(win, "Check the schedule");
	await expect.poll(() => tries.length).toBe(1);
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const again = await d.launch();
	await again.locator("#page-1").click();
	if (!(await again.locator(".here .chat").count()))
		await again.locator(".here .session-open").first().click();
	const retry = again.getByRole("button", { name: "Send again" });
	await expect(retry).toBeEnabled();
	const since = daemon.calls.length;
	await retry.click();
	await again.getByRole("button", { name: "Send anyway" }).click();
	await expect.poll(() => tries.length).toBe(2);
	assert.deepEqual(tries[0].input, tries[1].input);
	assert.ok(
		daemon.calls
			.slice(since)
			.some(
				(c) =>
					c.method === "thread/resume" &&
					c.params.developerInstructions?.includes("page read 1 --profile"),
			),
	);
	await d.close();
});

test("unsent words on a node survive closing Rig", async (t) => {
	const d = desktop(t);
	let w = await d.launch();
	await d.create();
	await d.title().fill("Island");
	const words = "The last ferry\nfrom the island";
	await w.locator("form.node-start textarea").fill(words);
	await d.close();
	w = await d.launch();
	await w.locator("#page-1").click();
	await expect(w.locator("form.node-start textarea")).toHaveValue(words);
	await w.locator("form.node-start textarea").fill("");
	await d.close();
	w = await d.launch();
	await w.locator("#page-1").click();
	await expect(w.locator("form.node-start textarea")).toHaveValue("");
	await d.close();
});

for (const edit of [true, false])
	test(`node drafts and a surviving launch bridge (new edit ${edit})`, async (t) => {
		const d = desktop(t),
			daemon = await sharedDaemon(t, d.home);
		const gate = Promise.withResolvers();
		daemon.beforeReservation = gate.resolve;
		let w = await d.launch();
		await d.create();
		await d.title().fill("Harbour");
		const words = "Check the morning crossing";
		await writeOnNode(w, words);
		const release = await gate.promise;
		await d.crash();
		w = await d.launch();
		await w.locator("#page-1").click();
		const box = w.locator("form.node-start textarea");
		await expect(box).toHaveValue(words);
		if (edit) {
			await box.fill("Review the evening route");
			await d.close();
		}
		release();
		await expect.poll(() => daemon.threads.size).toBe(1);
		if (!edit) {
			await expect(box).toHaveValue("");
			await d.close();
		}
		w = await d.launch();
		await w.locator("#page-1").click();
		await expect(w.locator("form.node-start textarea")).toHaveValue(
			edit ? "Review the evening route" : "",
		);
		assert.equal(daemon.threads.size, 1);
		await d.close();
	});

test("node start shows a failed preflight until the first delivery", {
	timeout: 36000,
}, async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	daemon.refuseFirst = true;
	const w = await d.launch();
	await d.create();
	const words = "Verify the evening route with the new map.";
	await writeOnNode(w, words);
	const reason = "Cannot start delivery. Rig will retry";
	await expect(w.locator(".here .activity")).toHaveText(reason);
	await expect(w.locator(".rail-chat button.rail-row").last()).toHaveAttribute(
		"title",
		/Cannot start delivery/,
	);
	const open = (name) =>
		w.getByRole("button", { name, exact: true }).first().click();
	await open("Conversations");
	const row = w.locator(".db-row[data-id='1']");
	await expect(row).toHaveAttribute("data-section", "Your turn");
	await expect(row).toContainText(words);
	await open("Nodes");
	await expect(w.locator(".node-people")).toContainText(reason);
	await open("Conversations");
	const adds = [];
	daemon.add = (params, reply) => {
		adds.push(params);
		const thread = daemon.threads.get(params.threadId);
		thread.turns.push({
			...assignmentTurn(params.clientUserMessageId, words),
			status: "inProgress",
			completedAt: null,
		});
		thread.status = { type: "active", activeFlags: [] };
		reply({ queuedSubmission: { ...params, id: "accepted" } });
		daemon.changed(thread);
	};
	daemon.refuseFirst = false;
	daemon.changed([...daemon.threads.values()][0]);
	await expect(row).toHaveAttribute("data-reason", "Working", {
		timeout: 16000,
	});
	assert.equal(adds.length, 1);
	assert.equal(adds[0].input[0].text, words);
	await d.close();
});
