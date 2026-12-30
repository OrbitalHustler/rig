import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { desktop, seedTree } from "../fixture-pages.mjs";
import { guest, selectDocument } from "./fixture.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
async function setup(t, files = false) {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Work", "First line\nSelect me", null],
		[2, "b", "Check release", "", 1],
	]);
	// Keep an actual linked reader available without talking to a provider.
	const rig = crypto.randomUUID();
	db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
	).run(rig, crypto.randomUUID());
	db.prepare("INSERT INTO links(rig,node) VALUES(?,1)").run(rig);
	db.prepare("INSERT INTO conversation_names VALUES(?,'Review release')").run(
		rig,
	);
	const bundle = join(d.home, "board");
	execFileSync(".rig/venv/bin/python", [
		"examples/apps/build.py",
		"examples/apps/kanban",
		bundle,
	]);
	if (files) {
		const folder = join(d.profile, "nodes/1");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "README.md"), "## Folder introduction");
		for (let i = 1; i <= 12; i++)
			writeFileSync(join(folder, `release-${i}.txt`), "Release notes");
	}
	const w = await d.launch();
	await w.locator("#page-1").click();
	execFileSync(
		"target/debug/rig",
		["app", "install", bundle, "--profile", d.profile],
		{ env: { HOME: d.home } },
	);
	await button(w, "Apps").click();
	await button(w, "Approve release").click();
	await button(w, "Attach").click();
	await expect(button(w, "Detach")).toBeVisible();
	await button(w, "Close").click();
	const open = async () => {
		await selectDocument(w, "Kanban");
		await expect.poll(async () => !!(await guest(d, w))).toBe(true);
		const board = await guest(d, w);
		board.setDefaultTimeout(4000);
		await expect(board.getByLabel("Move #2")).toBeEnabled();
		return board;
	};
	return { d, w, open };
}

test("title Enter targets the retained Notes selection while a rename is parked", async (t) => {
	const { d, w, open } = await setup(t);
	await d.resize(560, 360);
	await d.body().press("Control+End");
	await w.keyboard.press("Shift+Home");
	const board = await open();
	await button(board, "Rename Done").click();
	await board.getByLabel("Column name").fill("Keep draft");
	await d.title().click();
	await w.keyboard.press("End");
	await w.keyboard.press("Enter");
	await w.keyboard.type("Body");

	await expect(d.title()).toHaveValue("Work");
	await expect(d.body()).toBeFocused();
	await expect(d.body().locator(".cm-line").last()).toBeInViewport();
	await d.shot("typed");
	await expect(d.body()).toHaveText("First lineBody");
	await d.saved();
	const saved = JSON.parse(
		execFileSync(
			"target/debug/rig",
			["page", "read", "1", "--profile", d.profile],
			{ env: { HOME: d.home } },
		),
	);
	assert.equal(saved.title, "Work");
	assert.equal(saved.body, "First line\nBody");
	const again = await open();
	await expect(again.getByLabel("Column name")).toHaveValue("Keep draft");
	await button(again, "Cancel").click();
	await d.close();
});

for (const [width, height, compact] of [
	[560, 360, true],
	[680, 540, true],
	[930, 360, true],
	[680, 621, true],
	[1100, 800, false],
]) {
	test(`installed board, recovery and conversations at ${width} × ${height}`, async (t) => {
		const { d, w, open } = await setup(t);
		await d.resize(width, height);
		await w.locator(".make-conversation").click();
		const draft = w.locator(".ready-chat textarea");
		await draft.fill("Ask the team later\n".repeat(10));
		await expect(draft).toBeInViewport({ ratio: 1 });
		await expect(button(w, "Send")).toBeInViewport({ ratio: 1 });
		// A short window opens a chat over the whole document.
		if (height <= 620) await button(w, "Close conversation").click();
		const board = await open();
		const slot = await w.locator(".app-slot").boundingBox();
		await expect
			.poll(() => board.evaluate(() => innerHeight))
			.toBe(Math.floor(slot.y + slot.height) - Math.ceil(slot.y));
		const move = board.getByLabel("Move #2");
		await d.shot(`shell-${width}`);
		await d.windowShot(board, `board-${width}`);
		await expect(move).toBeInViewport({ ratio: 1 });
		await move.selectOption({ label: "Done" });
		await expect(
			board.getByRole("region", { name: "Done" }).getByText("Check release"),
		).toBeVisible();
		await button(board, "Rename Done").click();
		const column = board.getByLabel("Column name");
		await column.fill("Approved for release");
		await d.windowShot(board, `rename-${width}`);
		await expect(column).toBeInViewport({ ratio: 1 });
		await expect(button(board, "Save")).toBeInViewport({ ratio: 1 });
		await board.route("**/api/command", (route) => route.abort(), { times: 1 });
		await button(board, "Save").click();
		await expect(board.getByRole("alert")).toContainText("Unconfirmed");
		await d.windowShot(board, `pending-${width}`);
		for (const action of ["Retry", "Discard"])
			await expect(button(board, action)).toBeInViewport({ ratio: 1 });
		await button(board, "Retry").click();
		await expect(button(board, "Rename Approved for release")).toBeEnabled();
		if (compact) {
			await button(w, "Show node conversations").click();
			if (height <= 620) {
				await w.locator(".session-open").filter({ hasText: "Work" }).click();
			} else await expect(draft).toBeFocused();
		}
		await expect(draft).toHaveValue("Ask the team later\n".repeat(10));
		await expect(draft).toBeInViewport({ ratio: 1 });
		await d.shot(`conversation-${width}`);
		if (height <= 620) await button(w, "Close conversation").click();
		await w
			.locator(".session-open")
			.filter({ hasText: "Review release" })
			.click();
		await expect(w.locator(".here .chat")).toBeVisible();
		await d.close();
	});
}

test("Files pins a board alongside Note and History, separate from a real README.md", async (t) => {
	const { d, w, open } = await setup(t, true);
	await d.resize(1640, 900);
	const tree = w.locator(".document-tree");
	const pin = tree.locator(".application-entry");
	await expect(pin).toBeVisible();
	await expect(pin).toHaveAccessibleName("Kanban");
	await expect(pin).toHaveAttribute("aria-current", "false");
	await expect(button(tree, "README.md")).toBeVisible();
	await expect(button(tree, "Note")).toHaveAttribute("aria-current", "true");
	const board = await open();
	await expect(pin).toHaveAttribute("aria-current", "true");
	await expect(w.locator(".app-pin")).toHaveText("v1.0.0");
	await w.mouse.move(5, 5);
	await d.shot("wide-files");
	await d.windowShot(board, "wide-board");
	await button(board, "Rename Done").click();
	await board.getByLabel("Column name").fill("Parked in Files");
	await button(tree, "README.md").click();
	await expect(w.locator(".file-view")).toContainText("Folder introduction");
	await selectDocument(w, "History");
	await expect(w.locator(".page-history")).toBeVisible();
	await d.shot("wide-history");
	await selectDocument(w, "Note");
	await expect(d.body()).toBeFocused();
	await expect(d.body()).toHaveText("First lineSelect me");
	const again = await open();
	await expect(again.getByLabel("Column name")).toHaveValue("Parked in Files");
	await d.resize(560, 360);
	await button(w, "Show files").click();
	await expect(pin).toBeInViewport({ ratio: 1 });
	const win = await d.native(w);
	const shown = () =>
		win.evaluate((w) => w.contentView.children[0]?.getVisible());
	await expect.poll(shown).toBe(false);
	await w.mouse.move(5, 5);
	await d.shot("compact-files");
	const before = await pin.boundingBox();
	const scroll = tree.locator(".folder-scroll");
	assert(
		await scroll.evaluate((el) => {
			el.scrollTop = el.scrollHeight;
			return el.scrollTop > 0;
		}),
	);
	assert.deepEqual(await pin.boundingBox(), before);
	await w.keyboard.press("Escape");
	await expect.poll(shown).toBe(true);
	await expect(again.getByLabel("Column name")).toHaveValue("Parked in Files");
	await button(w, "Show files").click();
	await pin.click();
	await expect.poll(shown).toBe(true);
	await expect
		.poll(() =>
			win.evaluate((w) => w.contentView.children[0].webContents.isFocused()),
		)
		.toBe(true);
	await button(again, "Cancel").click();
	await d.close();
});
