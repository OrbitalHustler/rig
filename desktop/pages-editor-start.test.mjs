import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import {
	desktop,
	desktopCheckout,
	fixtureDatabase,
	reopenTab,
	stopTrial,
	trial,
	waitingForLock,
} from "./fixture-pages.mjs";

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
