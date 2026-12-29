import assert from "node:assert/strict";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { place } from "../kanban/frontend/placement.js";
import { fixture } from "./fixture.mjs";

const lane = (page, name) => page.getByRole("region", { name });
const menu = (page, id) =>
	page.getByRole("combobox", { name: `Move #${id}`, exact: true });
const titles = (page, name) =>
	lane(page, name).getByRole("article").getByRole("button");
const screenshot = async (page, name) => {
	if (process.env.SCREENSHOTS)
		await page.screenshot({
			path: join(process.env.SCREENSHOTS, `${name}.png`),
			fullPage: true,
		});
};
test("only current children once each, new IDs append to Unsorted", () => {
	const columns = { unsorted: [9, 4], active: [7, 8, 9], done: [8] };
	assert.deepEqual(place(columns, [8, 4, 9, 2, 3]), {
		visible: { unsorted: [9, 4, 2, 3], active: [8], done: [] },
		unplaced: [2, 3],
	});
});

test("two views share ordered placements, live titles and membership without editing Rig", async (t) => {
	const { page } = await fixture(t, "kanban");
	const rows = [
		{ id: 12, title: "Review mockups" },
		{ id: 13, title: "Review mockups" },
		{ id: 27, title: "Collect feedback on the revised navigation" },
		{ id: 46, title: "Prepare release notes" },
	];
	const opened = [];
	const tree = {
		children: async () => rows,
		open: async (id) => {
			opened.push(id);
			return true;
		},
	};
	const a = await page("left", tree),
		b = await page("right", tree);
	await expect(titles(b, "Unsorted")).toHaveText(rows.map((r) => r.title));
	const before = structuredClone(rows);
	await menu(a, 13).focus();
	await a.keyboard.press("ArrowDown");
	await expect(menu(lane(b, "In progress"), 13)).toBeVisible();
	await expect(menu(a, 13)).toBeFocused();
	await a
		.locator("article")
		.filter({ has: menu(a, 46) })
		.dragTo(lane(a, "Done"));
	await expect(menu(lane(b, "Done"), 46)).toBeVisible();
	await menu(a, 27).selectOption({ label: "Move up" });
	await expect(titles(b, "Unsorted")).toHaveText([
		rows[2].title,
		rows[0].title,
	]);
	assert.deepEqual(rows, before);
	await b.reload();
	await expect(menu(lane(b, "In progress"), 13)).toBeVisible();
	await screenshot(b, "board");
	await b.setViewportSize({ width: 320, height: 540 });
	await screenshot(b, "narrow");
	for (const section of await b.getByRole("region").all()) {
		assert.ok(
			await section.evaluate((lane) => lane.scrollHeight <= lane.clientHeight),
			"Cards fit inside each stacked lane",
		);
	}
	assert.ok(
		await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
	);
	rows[1].title = "Test navigation";
	await expect(titles(a, "In progress")).toHaveText(["Test navigation"]);
	await titles(a, "In progress").click();
	await expect.poll(() => opened).toEqual([13]);
	const [departed] = rows.splice(1, 1);
	await expect(menu(a, 13)).toHaveCount(0);
	await menu(a, 12).selectOption({ label: "Done" });
	await expect(menu(lane(b, "Done"), 12)).toBeVisible();
	rows.push(departed, { id: 90, title: "Test navigation" });
	await expect(menu(lane(a, "In progress"), 13)).toBeVisible();
	await expect(menu(lane(a, "Unsorted"), 90)).toBeVisible();
	await expect(a.getByRole("article")).toHaveCount(rows.length);
});

test("a refused open and failed membership read recover without stale cards", async (t) => {
	const { page } = await fixture(t, "kanban");
	let offline = false;
	const rows = [{ id: 3, title: "A task" }];
	const a = await page("left", {
		children: async () => {
			if (offline) throw Error("offline");
			return rows;
		},
		open: async () => false,
	});
	await a.getByRole("button", { name: "A task" }).click();
	await expect(a.getByRole("alert")).toContainText("Could not open #3");
	offline = true;
	await expect(a.getByRole("alert")).toContainText("unavailable");
	await expect(a.getByRole("article")).toHaveCount(0);
	rows.pop();
	offline = false;
	await expect(a.getByRole("alert")).toHaveCount(0);
	await screenshot(a, "empty");
	await expect(a.getByRole("article")).toHaveCount(0);
});

test("a competing move cannot overwrite a newer placement", async (t) => {
	const { page } = await fixture(t, "kanban");
	const tree = { children: async () => [{ id: 8, title: "Test prototype" }] };
	const a = await page("left", tree),
		b = await page("right", tree);
	await a.setViewportSize({ width: 320, height: 320 });
	const held = Promise.withResolvers(),
		captured = Promise.withResolvers();
	await a.route("**/api/command", async (route) => {
		captured.resolve();
		await held.promise;
		await route.continue();
	});
	await menu(a, 8).selectOption({ label: "In progress" });
	await captured.promise;
	await menu(b, 8).selectOption({ label: "Done" });
	await expect(menu(lane(a, "Done"), 8)).toBeVisible();
	held.resolve();
	await expect(a.getByRole("alert")).toContainText("Conflict");
	await expect(menu(a, 8)).toBeDisabled();
	await screenshot(a, "conflict");
	await expect(a.getByRole("button", { name: "Discard" })).toBeInViewport({
		ratio: 1,
		timeout: 500,
	});
	await a.getByRole("button", { name: "Discard" }).click();
	await expect(menu(lane(a, "Done"), 8)).toBeEnabled();
});

const renameButton = (page, label) =>
	page.getByRole("button", { name: `Rename ${label}`, exact: true });
const nameInput = (page) => page.getByRole("textbox", { name: "Column name" });

test("two instances share code and keep independent column names and placement after restart", async (t) => {
	const { page, stop } = await fixture(t, "kanban");
	const tree = { children: async () => [{ id: 9, title: "Check navigation" }] };
	const a = await page("left", tree, "work");
	const b = await page("left", tree, "home");
	await expect(renameButton(a, "Unsorted")).toHaveCount(0);
	await menu(a, 9).selectOption({ label: "Done" });
	await renameButton(a, "Done").click();
	await nameInput(a).fill("Unsorted");
	await nameInput(a).press("Enter");
	await expect(nameInput(a)).toBeVisible();
	await nameInput(a).fill("Shipped");
	await screenshot(a, "rename");
	const submitted = a.waitForRequest("**/api/command");
	const acknowledged = a.waitForRequest(
		(req) => req.url().endsWith("/rig/pending") && req.method() === "DELETE",
	);
	await a.getByRole("button", { name: "Save" }).click();
	assert.equal(
		(await acknowledged).headers()["idempotency-key"],
		(await submitted).headers()["idempotency-key"],
	);
	await expect(menu(lane(a, "Shipped"), 9)).toBeEnabled();
	await expect(renameButton(b, "Done")).toBeEnabled();
	await renameButton(b, "In progress").click();
	await nameInput(b).fill("Cooking");
	await nameInput(b).press("Enter");
	await menu(b, 9).selectOption({ label: "Cooking" });
	await expect(menu(lane(b, "Cooking"), 9)).toBeEnabled();
	await stop();
	const work = await page("left", tree, "work");
	const home = await page("left", tree, "home");
	await expect(menu(lane(work, "Shipped"), 9)).toBeEnabled();
	await expect(renameButton(work, "In progress")).toBeEnabled();
	await expect(menu(lane(home, "Cooking"), 9)).toBeEnabled();
	await expect(renameButton(home, "Done")).toBeEnabled();
});

test("a competing rename retains the pending name across reload", async (t) => {
	const { page } = await fixture(t, "kanban");
	const tree = { children: async () => [] };
	const a = await page("left", tree),
		b = await page("right", tree);
	await renameButton(a, "In progress").click();
	await nameInput(a).fill("Building");
	await renameButton(b, "In progress").click();
	await nameInput(b).fill("In review");
	await nameInput(b).press("Enter");
	await expect(a.locator("#active")).toHaveAttribute("aria-label", "In review");
	await nameInput(a).press("Enter");
	await expect(a.getByRole("alert")).toContainText("Conflict");
	await a.reload();
	await expect(a.getByRole("alert")).toContainText("Building");
	await expect(renameButton(a, "In review")).toBeDisabled();
	await a.getByRole("button", { name: "Discard" }).click();
	await expect(renameButton(a, "In review")).toBeEnabled();
});

test("reconnect inside the rename dialog keeps unsubmitted text", async (t) => {
	const { page, child, start } = await fixture(t, "kanban", "manual");
	const a = await page("left", { children: async () => [] });
	await renameButton(a, "Done").click();
	await nameInput(a).fill("Ready to publish");
	const exited = once(child, "exit");
	child.kill("SIGKILL");
	await exited;
	const dialog = a.getByRole("dialog");
	await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
	await start();
	await dialog
		.getByRole("button", { name: "Reconnect" })
		.click({ timeout: 2000 });
	await expect(nameInput(a)).toHaveValue("Ready to publish");
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(renameButton(a, "Ready to publish")).toBeEnabled();
});

for (const operation of ["rename", "move"]) {
	test(`discarding a denied first ${operation} keeps it out of later saves and restarts`, async (t) => {
		const { page, child, stop, start } = await fixture(t, "kanban", "deny");
		const tree = {
			children: async () => [{ id: 8, title: "Check prototype" }],
		};
		const board = await page("left", tree);
		const state = (view) =>
			view.evaluate(async () => (await fetch("/api/state")).json());
		const pending = () =>
			board.evaluate(async () => (await fetch("/rig/pending")).json());
		await expect(menu(lane(board, "Unsorted"), 8)).toBeEnabled();
		const initial = await state(board);
		const failure = board.waitForResponse("**/api/command");
		if (operation === "rename") {
			await renameButton(board, "Done").click();
			await nameInput(board).fill("Discarded");
			await nameInput(board).press("Enter");
		} else {
			await menu(board, 8).selectOption({ label: "Done" });
		}
		const response = await failure;
		assert.equal(response.status(), 503);
		await expect(board.getByRole("alert")).toContainText("Storage error");
		const request = response.request();
		assert.deepEqual(
			request.postDataJSON(),
			operation === "rename"
				? { column: "done", name: "Discarded" }
				: { id: 8, column: "done", before: null, unplaced: [8] },
		);
		const intent = {
			body: request.postData(),
			key: request.headers()["idempotency-key"],
			revision: '"0"',
		};
		assert.deepEqual(await pending(), intent);
		assert.deepEqual(
			await board.evaluate(() => window.rigPendingCommand),
			intent,
		);
		const denied = await state(board);
		await board.getByRole("button", { name: "Discard", exact: true }).click();
		await expect(renameButton(board, "In progress")).toBeEnabled();
		assert.equal(await pending(), null);
		const discarded = await state(board);

		await renameButton(board, "In progress").click();
		await nameInput(board).fill("Approved");
		await nameInput(board).press("Enter");
		await expect(renameButton(board, "Approved")).toBeEnabled();
		const saved = await state(board);
		await stop();
		const exited = once(child, "exit");
		child.stdin.end();
		assert.equal((await exited)[0], 0);
		await start();
		const reopened = await page("left", tree);
		await expect(renameButton(reopened, "Approved")).toBeEnabled();
		const restarted = await state(reopened);
		const accepted = { ...initial, revision: 1, names: { active: "Approved" } };
		assert.deepEqual(
			{ denied, discarded, saved, restarted },
			{
				denied: initial,
				discarded: initial,
				saved: accepted,
				restarted: accepted,
			},
		);
		await expect(renameButton(reopened, "Done")).toBeEnabled();
		await expect(menu(lane(reopened, "Unsorted"), 8)).toBeEnabled();
	});
}
