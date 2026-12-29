import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { appDesktop, guest } from "./fixture.mjs";

test("Work reflects live Rig membership and preserves placement across navigation and restart", async (t) => {
	const bundles = [join(import.meta.dirname, "../../examples/apps/kanban")];
	const patch = mkdtempSync("/tmp/rig-board-patch-");
	t.after(() => rmSync(patch, { recursive: true, force: true }));
	cpSync(bundles[0], patch, { recursive: true });
	const manifest = join(patch, "rig.json");
	const release = JSON.parse(readFileSync(manifest));
	release.version = "1.0.1";
	writeFileSync(manifest, JSON.stringify(release));
	const stylesheet = join(patch, "frontend/board.css");
	writeFileSync(
		stylesheet,
		readFileSync(stylesheet, "utf8").replace("No cards", "Drop a card here"),
	);
	bundles.push(patch);
	const d = appDesktop(
		t,
		[
			[1, "a", "Work", "Private notes", null],
			[2, "b", "Kitchen", "Other notes", null],
			[3, "c", "Fix scrolling", "", 1],
			[4, "d", "Grandchild", "", 3],
			[5, "e", "Order samples", "", 2],
			[6, "f", "Review release", "", 1],
		],
		[1, 2].map((node) => ({
			node,
			name: "Board",
			id: `board-${node}`,
			default: "app",
			bundles,
		})),
	);
	function cli(...args) {
		return JSON.parse(
			execFileSync(
				"target/debug/rig",
				["page", ...args.map(String), "--profile", d.profile],
				{ input: "", env: { HOME: d.home } },
			),
		);
	}
	function change(kind, id, ...args) {
		return cli(kind, id, "--tree-version", cli("tree").treeVersion, ...args);
	}
	let w = await d.launch(d.profile, undefined, [1480, 900]);
	async function board(version = "1.0.0") {
		await expect(w.getByLabel("App version")).toHaveValue(version);
		await expect.poll(async () => Boolean(await guest(d, w))).toBe(true);
		return guest(d, w);
	}
	await w.locator("#page-1").click();
	let app = await board();
	const card = (name) => app.getByRole("button", { name, exact: true });
	const placed = (name, column) =>
		app
			.getByRole("region", { name: column, exact: true })
			.getByRole("button", { name, exact: true });
	await expect(placed("Fix scrolling", "Unsorted")).toBeVisible();
	await expect(card("Grandchild")).toHaveCount(0);
	await expect(card("Order samples")).toHaveCount(0);
	await app
		.getByLabel("Move #3", { exact: true })
		.selectOption({ label: "Done" });
	await expect(placed("Fix scrolling", "Done")).toBeVisible();
	expect(cli("read", 3).parent).toBe(1);
	await app.getByRole("button", { name: "Rename In progress" }).click();
	const name = app.getByRole("textbox", { name: "Column name" });
	await name.fill("Reviewing");
	await name.press("Enter");
	await expect(
		app.getByRole("button", { name: "Rename Reviewing" }),
	).toBeEnabled();
	const fresh = cli("create", "--title", "New task", "--parent", 1);
	await expect(placed("New task", "Unsorted")).toBeVisible();
	cli(
		"write",
		fresh.id,
		"--title",
		"Renamed task",
		"--revision",
		fresh.revision,
	);
	await expect(card("Renamed task")).toBeVisible();
	await expect(card("New task")).toHaveCount(0);
	change("move", 3, "--parent", 2);
	await expect(card("Fix scrolling")).toHaveCount(0);
	change("move", 3, "--parent", 1);
	await expect(placed("Fix scrolling", "Done")).toBeVisible();
	change("delete", 3);
	await expect(card("Fix scrolling")).toHaveCount(0);
	change("restore", 3);
	await expect(placed("Fix scrolling", "Done")).toBeVisible();
	await expect(card("Fix scrolling")).toHaveCount(1);
	async function upgrade() {
		await w.getByLabel("App version").selectOption("1.0.1");
		await expect.poll(() => app.isClosed()).toBe(true);
		app = await board("1.0.1");
		await expect
			.poll(() =>
				app
					.locator(".cards:empty")
					.first()
					.evaluate((el) => getComputedStyle(el, "::before").content),
			)
			.toContain("Drop a card here");
	}
	await upgrade();
	await expect(placed("Fix scrolling", "Done")).toBeVisible();
	const win = await d.native(w);
	await expect
		.poll(() => win.evaluate((w) => w.contentView.children[0]?.getVisible()))
		.toBe(true);
	await d.windowShot(app, "work-board");
	await card("Fix scrolling").click();
	await expect(d.title()).toHaveValue("Fix scrolling");
	await w.getByRole("button", { name: "Back", exact: true }).click();
	app = await board("1.0.1");
	await expect(placed("Fix scrolling", "Done")).toBeVisible();
	await w.locator("#page-2").click();
	await expect(d.title()).toHaveValue("Kitchen");
	app = await board();
	await expect(placed("Order samples", "Unsorted")).toBeVisible();
	await expect(card("Fix scrolling")).toHaveCount(0);
	await expect(
		app.getByRole("button", { name: "Rename In progress" }),
	).toBeEnabled();
	await upgrade();
	await expect(placed("Order samples", "Unsorted")).toBeVisible();
	await d.close();
	w = await d.launch(d.profile, undefined, [1480, 900]);
	await w.locator("#page-1").click();
	await expect(d.title()).toHaveValue("Work");
	app = await board("1.0.1");
	await expect(placed("Fix scrolling", "Done")).toBeVisible();
	await w.locator("#page-1").click({ button: "right" });
	await w
		.getByRole("dialog")
		.getByRole("button", { name: "New space" })
		.click();
	await expect(w.locator("#page-2")).toHaveCount(0);
	await w.locator("#page-1").click();
	app = await board("1.0.1");
	await expect(placed("Fix scrolling", "Done")).toBeVisible();
	await expect(
		app.getByRole("button", { name: "Rename Reviewing" }),
	).toBeEnabled();
	expect(cli("read", 1).body).toBe("Private notes");
	await d.close();
});
