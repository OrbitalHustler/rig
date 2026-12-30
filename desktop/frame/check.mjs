import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { build, preview } from "vite";

const proof = resolve(process.argv[2] ?? "artifacts/app");
const outDir = await mkdtemp(join(tmpdir(), "rig-app-"));
const config = {
	root: "desktop",
	configFile: resolve("vite.config.ts"),
	logLevel: "warn",
	build: {
		outDir,
		emptyOutDir: true,
		rolldownOptions: { input: resolve("desktop/app/index.html") },
	},
};
await mkdir(proof, { recursive: true });
await build(config);
const server = await preview({
	...config,
	preview: { host: "127.0.0.1", port: 0 },
});
const browser = await chromium.launch({
	executablePath: process.env.RIG_CHROMIUM,
});
try {
	for (const width of [1440, 760]) {
		const page = await browser.newPage({ viewport: { width, height: 1000 } });
		const errors = [];
		page.on("pageerror", (err) => errors.push(err.message));
		page.setDefaultTimeout(3500);
		await page.goto("about:blank#prior");
		await page.goto(`${server.resolvedUrls.local[0]}app/`);
		page.on("console", (m) => {
			if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
		});
		const top = page.locator(".frame-top"),
			rail = page.locator(".rail"),
			view = page.locator(".frame-view:visible"),
			middle = view.locator(".side-middle"),
			side = view.locator(".side-list");
		const btn = (root, name) => root.getByRole("button", { name, exact: true });
		const nav = (name) => btn(top, name).click();
		const shot = async (name) => {
			await page.evaluate(() => document.fonts.ready);
			await page.evaluate(() =>
				Promise.all(
					document.getAnimations().map((a) => a.finished.catch(() => {})),
				),
			);
			await page.screenshot({
				path: join(proof, `frame-${name}-${width}.png`),
			});
		};
		await page.locator(".try summary").click();
		await nav("a lot");
		if (width === 760) await btn(rail, "Show the names").click();
		await expect(rail.locator("section")).toHaveCount(4);
		await expect(
			rail.getByRole("region", { name: "Nodes" }).locator(".rail-row"),
		).toHaveCount(63);
		await expect(top.locator("[aria-current=true]")).toHaveCount(1);
		await shot("dashboard");
		const sample = view.locator('.db-row[data-id="15"]');
		const marks = sample.locator(".frame-marks");
		const geometry = () =>
			sample.evaluate((row) =>
				Array.from(
					row.querySelectorAll(".db-name a,time,.db-words,.db-badge"),
					(el) => [
						el.offsetLeft,
						el.offsetTop,
						el.offsetWidth,
						el.offsetHeight,
					],
				),
			);
		await expect(marks).toHaveCSS("opacity", "0");
		const beforeMarks = await geometry();
		await sample.hover();
		await expect(marks).toHaveCSS("opacity", "1");
		assert.deepEqual(await geometry(), beforeMarks);
		await page.mouse.move(0, 0);
		await sample.locator(".db-name a").focus();
		await page.keyboard.press("Tab");
		await expect(btn(sample, "Pin Quick open resize fix")).toBeFocused();
		await expect(marks).toHaveCSS("opacity", "1");
		assert.deepEqual(await geometry(), beforeMarks);
		await sample.evaluate((row) => {
			row.querySelector(".frame-marks").style.display = "none";
		});
		assert.deepEqual(await geometry(), beforeMarks);
		await sample.evaluate((row) => {
			row.querySelector(".frame-marks").style.display = "";
		});
		const edge = btn(rail, "Resize sidebar");
		const resize = async (grip, dx, dy) => {
			const box = await grip.boundingBox();
			const x = box.x + box.width / 2,
				y = box.y + box.height / 2;
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x + dx, y + dy, { steps: 6 });
			await page.mouse.up();
		};
		const original = await rail.boundingBox();
		await resize(edge, 28, 0);
		assert.equal((await rail.boundingBox()).width, original.width + 28);
		await edge.dblclick();
		assert.equal((await rail.boundingBox()).width, original.width);
		const divider = btn(rail, "Resize above Nodes");
		const y = (await divider.boundingBox()).y;
		await resize(divider, 0, 36);
		assert((await divider.boundingBox()).y > y + 20);
		await divider.dblclick();
		await expect
			.poll(async () => Math.round((await divider.boundingBox()).y))
			.toBe(Math.round(y));
		const long = rail
			.locator(".rail-row")
			.filter({ hasText: "Compare every moving" });
		await long.hover();
		await expect(long).toHaveAttribute("data-clipped", "");
		assert.equal((await rail.boundingBox()).width, original.width);
		await shot("long");

		await view.locator(".db-toggle").click();
		await view
			.locator(".db-shortcuts button")
			.filter({ hasText: "Migration tests" })
			.click();
		await expect(view.locator('[data-id="3"]')).toBeInViewport();
		const list = view.locator(".db-list");
		const link = (root, name) =>
			root.getByRole("link", { name: `Open ${name}`, exact: true });
		await link(view, "Rig pilot #1").scrollIntoViewIfNeeded();
		const dashboardAt = await list.evaluate((el) => el.scrollTop);
		await link(view, "Rig pilot #1").click();
		const field = middle.getByRole("textbox", { name: "Message" });
		await field.fill("Keep this here");
		await field.press("Alt+ArrowLeft");
		assert.equal(await field.evaluate((el) => el.selectionStart), 10);
		await field.press("Alt+ArrowRight");
		assert.equal(await field.evaluate((el) => el.selectionStart), 14);
		const cdp = await page.context().newCDPSession(page);
		async function mouse(button) {
			for (const type of ["mousePressed", "mouseReleased"])
				await cdp.send("Input.dispatchMouseEvent", {
					type,
					x: 450,
					y: 500,
					button,
					clickCount: 1,
				});
		}
		await mouse("back");
		await expect(list).toBeVisible();
		assert.equal(await list.evaluate((el) => el.scrollTop), dashboardAt);
		await mouse("forward");
		await expect(field).toHaveValue("Keep this here");

		await btn(side, "Live page sequence").click();
		await link(side.locator(".side-tree"), "Migration tests #3").click();
		await expect(side.locator(".permission")).toContainText("cargo test");
		await shot("worker");
		await btn(side, "Open Live pages in middle").click();
		await expect(middle.locator("h2")).toHaveText("Live pages");
		await expect(top.locator(".frame-tab")).toHaveCount(1);
		await shot("page");
		await nav("Back");
		await expect(field).toHaveValue("Keep this here");
		await expect(side.locator(".side-tree [aria-current=true]")).toContainText(
			"Migration tests",
		);
		await nav("Forward");
		await expect(middle.locator("h2")).toHaveText("Live pages");
		await nav("Back");
		await btn(side, "Deny").click();
		await expect(side.locator(".permission")).toHaveCount(0);
		await nav("Conversations");
		assert.equal(await list.evaluate((el) => el.scrollTop), dashboardAt);
		await expect(view.locator('[data-id="3"]')).not.toContainText(
			"Asks permission",
		);
		await btn(rail, "Move pilot").click();
		await expect(middle.locator(".question-sheet")).toBeVisible();
		await shot("questions");
		await btn(side, "Packing").click();
		await page.setViewportSize({ width, height: 720 });
		await link(side.locator(".side-tree"), "Packing the shelves #58").click();
		const reading = side.locator(".side-reader .read-log");
		const at = await reading.evaluate((el) => {
			el.scrollTop = 35;
			return el.scrollTop;
		});
		assert(at > 0);
		await expect.poll(() => reading.evaluate((el) => el.scrollTop)).toBe(at);
		await link(side.locator(".side-tree"), "Bubble wrap order #63").click();
		await nav("Back");
		await expect.poll(() => reading.evaluate((el) => el.scrollTop)).toBe(at);
		await nav("Forward");
		await page.setViewportSize({ width, height: 1000 });
		await expect(side.locator(".permission")).toHaveCount(1);
		await nav("Nodes");
		await shot("nodes");
		await btn(view, "New conversation on Bug fixes").click();
		const start = middle.locator(".node-start textarea");
		await expect(start).toBeFocused();
		await start.fill("Inspect the quick open list");
		await start.press("Enter");
		await expect(side.locator("[data-expanded=true]")).toContainText(
			"Inspect the quick open list",
		);
		await nav("Conversations");
		await expect(
			view.getByRole("link", { name: /^Open Inspect the quick open list #/ }),
		).toHaveCount(1);
		await nav("Nodes");
		await expect(linkInNodes("Inspect the quick open list")).toHaveCount(1);
		function linkInNodes(name) {
			return view.locator(".node-people a").filter({ hasText: name });
		}
		await btn(rail, "Quote comparison").click({ modifiers: ["Control"] });
		await expect(btn(top, "Nodes")).toHaveAttribute("aria-current", "true");
		await btn(rail, "Quote comparison").click();
		await expect(btn(top, "Quote comparison")).toHaveCount(1);
		await nav("Close Quote comparison");
		await expect(btn(top, "Quote comparison")).toHaveCount(0);
		await rail
			.locator("section[aria-label=Spaces] button")
			.filter({ hasText: "Kitchen" })
			.click();
		await expect(view.locator(".db-list")).toContainText("Quote comparison");
		await expect(view.locator(".db-list")).not.toContainText("Migration tests");
		await expect(top.locator(".frame-tab")).toHaveCount(0);
		await shot("space");
		await btn(rail, "Show Workspaces").click();
		await expect(rail).toContainText("No active workspaces");
		await rail
			.locator("section[aria-label=Nodes] .rail-label button")
			.last()
			.click();
		await expect(rail.locator(".rail-items:visible")).toHaveCount(1);
		await rail
			.locator("section[aria-label=Nodes] .rail-label button")
			.last()
			.click();
		await expect(rail.locator(".rail-items:visible")).toHaveCount(4);
		await rail
			.locator("section[aria-label=Spaces] button")
			.filter({ hasText: "All of this computer" })
			.click();
		await nav("Rig pilot");
		await expect(field).toHaveValue("Keep this here");
		await nav("Nodes");
		await btn(view, "New conversation on Live pages").click();
		await start.fill("Compare old and new");
		await nav("Rig pilot");
		await btn(side, "Open Live pages in middle").click();
		await expect(start).toHaveValue("Compare old and new");
		await expect(side.locator("[data-expanded=true]")).toContainText(
			"Rig pilot",
		);
		await nav("Back");
		await nav("Nodes");
		await btn(view, "New conversation on Live pages").click();
		await expect(start).toHaveValue("Compare old and new");
		await nav("Close Live pages");
		await btn(
			rail.getByRole("region", { name: "Nodes" }),
			"Live pages",
		).click();
		await expect(start).toHaveValue("Compare old and new");
		await page.reload();
		await view.locator(".db-top").first().dblclick();
		await expect(middle.locator("h2")).toHaveText("Rig development");
		await btn(rail, "Rig pilot").click();
		const head = btn(side, "Live page sequence");
		await head.dblclick();
		await expect(middle.locator("h1")).toHaveText("Live page sequence");
		await nav("Back");
		await expect(head).toHaveAttribute("aria-expanded", "false");
		await nav("Forward");
		await nav("Back");
		await head.click();
		const member = link(side.locator(".side-tree"), "Migration tests #3");
		await member.dblclick();
		await expect(middle.locator("h1")).toHaveText("Migration tests");
		await nav("Back");
		const selected = side.locator(".side-tree [aria-current=true] b");
		await expect(selected).toHaveText("Live page sequence");
		await member.click();
		await member.dblclick();
		await nav("Back");
		await expect(selected).toHaveText("Migration tests");
		await nav("Back");
		await expect(selected).toHaveText("Live page sequence");
		await link(middle, "Live page sequence #2").dblclick();
		await expect(middle.locator("h1")).toHaveText("Live page sequence");
		await nav("Back");
		await expect(selected).toHaveText("Live page sequence");
		const promote = btn(side, "Open Live pages in middle");
		await promote.click({ button: "middle" });
		await promote.click({ modifiers: ["Control"] });
		await expect(btn(top, "Live pages")).toHaveCount(1);
		await expect(middle.locator("h1")).toHaveText("Rig pilot");
		await nav("Forward");
		await nav("Nodes");
		await nav("Back");
		const up = btn(view.locator("nav"), "Rig pilot");
		await up.click({ modifiers: ["Control"] });
		await up.click({ button: "middle" });
		await expect(btn(top, "Rig pilot")).toHaveCount(1);
		await expect(middle.locator("h1")).toHaveText("Live page sequence");
		await nav("Forward");
		await expect(btn(top, "Nodes")).toHaveAttribute("aria-current", "true");
		const live = rail
			.locator("section[aria-label=Spaces] .rail-row")
			.filter({ hasText: "Live pages" });
		await live.click();
		await btn(rail, "Live page sequence").click();
		await btn(middle, "Stop reply").click();
		await nav("Conversations");
		await btn(view, "Done Live page sequence #2").click();
		await expect(view.locator('.db-list [data-id="3"]')).toContainText(
			"Asks permission",
		);
		await expect(view.locator(".db-toggle")).toHaveText("For you 1");
		await btn(rail, "Migration tests").click();
		await btn(middle, "Deny").click();
		await btn(middle, "Stop reply").click();
		await nav("Conversations");
		await btn(view, "Done Migration tests #3").click();
		await btn(view, "Undo Migration tests #3").click();
		await expect(btn(view, "Done Migration tests #3")).toHaveCount(1);
		const press = (k) => page.keyboard.press(k);
		const scene = async (name) => {
			await page.locator(".try summary").click();
			await nav(name);
		};
		await scene("reset");
		await expect(top.locator(".frame-tab")).toHaveCount(0);
		await expect(
			rail.locator("section[aria-label=Nodes] .rail-row"),
		).toHaveCount(20);
		if (width === 760) await press("Control+b");
		await press("Control+b");
		await expect(btn(rail, "Show the names")).toBeVisible();
		await shot("narrow");
		await btn(rail, "New space").click();
		await expect(page.getByLabel("Name of the space")).toHaveValue("");
		await press("Escape");
		await expect(btn(rail, "Show the names")).toBeVisible();

		await btn(rail, "Kitchen").click();
		await press("Control+b");
		await press("Alt+Shift+ArrowUp");
		await expect(page.locator(".frame-brand")).toHaveText("Live pages");
		await press("Alt+Shift+ArrowDown");
		await press("Alt+Backquote");
		await expect(page.locator(".frame-brand")).toHaveText("Live pages");
		await press("Alt+Shift+1");
		await press("Control+k");
		await press("Control+k");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await nav("Go to anything");
		const dialog = page.getByRole("dialog"),
			query = dialog.getByRole("textbox");
		await expect(dialog.locator(".matches button")).toHaveCount(5);
		await query.fill("live");
		await shot("jump");
		await expect(dialog.locator(".highlight")).toHaveCSS(
			"background-color",
			"rgba(0, 0, 0, 0)",
		);
		await expect(dialog.locator(".highlight .hit")).not.toHaveCSS(
			"background-color",
			"rgba(0, 0, 0, 0)",
		);
		await query.fill("TeStS MIG");
		await press("Enter");
		await expect(middle.locator("h1")).toHaveText("Migration tests");
		await press("Control+k");
		await query.fill("#1");
		await expect(
			dialog.locator(".matches small").filter({ hasText: /^#1$/ }),
		).toHaveCount(2);
		await press("ArrowDown");
		await press("ArrowUp");
		await press("Enter");
		await expect(field).toHaveValue("");
		await field.fill("Draft here");
		await btn(middle, "Pin Rig pilot").click();
		await btn(middle, "Hold Rig pilot").click();
		await press("Alt+v");
		await expect(page.locator(".held")).toBeVisible();
		await shot("pinned");
		await press("Alt+1");
		await link(page.locator(".held"), "Live page sequence #2").click();
		await expect(middle.locator("h1")).toHaveText("Live page sequence");
		await shot("held");
		await btn(page.locator(".pins"), "Release Rig pilot").click();
		await press("Alt+2");
		await expect(field).toHaveValue("Draft here");
		await press("Alt+w");
		await expect(btn(top, "Rig pilot")).toHaveCount(0);
		await nav("Undo");
		await expect(middle.locator("h1")).toHaveText("Live page sequence");
		await press("Alt+2");
		await expect(field).toHaveValue("Draft here");
		await press("Alt+c");
		await btn(rail, "New space").click();
		await dialog.getByLabel("Name of the space").fill("Remodel");
		await dialog.getByRole("checkbox", { name: "New kitchen" }).check();
		await expect(
			dialog.getByRole("checkbox", { name: "Oven", exact: true }),
		).toBeDisabled();
		await shot("edit");
		await btn(dialog, "Done").click();
		await expect(page.locator(".pins")).toHaveCount(0);
		await expect(view).toContainText("Quote comparison");
		await press("Alt+n");
		await shot("start");
		await expect(dialog.getByRole("textbox")).toBeFocused();
		await page.keyboard.type("Order");
		await press("Escape");
		await press("Alt+n");
		await expect(dialog.getByRole("textbox")).toHaveValue("Order");
		await dialog.getByRole("textbox").fill("Order a sink");
		await press("Enter");
		await expect(middle.locator("h1")).toContainText("Order a sink");
		await nav("New conversation");
		await dialog.getByRole("textbox").fill("Review the drawing");
		await press("Enter");
		await expect(side.locator("[data-expanded=true]")).toContainText(
			"Review the drawing",
		);
		await btn(side, "No node · In Remodel").click();
		await dialog.getByRole("checkbox", { name: "Money" }).check();
		await dialog.getByRole("combobox").selectOption("9");
		await nav("Conversations");
		await expect(view).toContainText("Order a sink");
		await expect(view).not.toContainText("Review the drawing");
		await btn(rail, "Edit Remodel").click();
		await dialog.getByLabel("Name of the space").fill("Kitchen plan");
		await btn(dialog, "Done").click();
		await press("Alt+1");
		await expect(middle).toContainText("Order a sink");
		await btn(rail, "Edit Kitchen plan").click();
		await btn(dialog, "Remove space").click();
		await btn(dialog, "Confirm removal").click();
		await expect(page.locator(".frame-brand")).toHaveText(
			"All of this computer",
		);
		await press("Alt+v");
		await btn(view.locator('[data-node="8"]'), "Go to its space").click();
		await expect(page.locator(".frame-brand")).toHaveText("Live pages");
		await press("Alt+ArrowLeft");
		await btn(view.locator('[data-node="9"]'), "New space").click();
		await expect(page.locator(".frame-brand")).toHaveText("Bug fixes");
		await expect(middle.locator("h2")).toHaveText("Bug fixes");
		await expect(view).toContainText("Review the drawing");
		await nav("Back");
		await expect(btn(top, "Nodes")).toHaveAttribute("aria-current", "true");
		await expect(page.locator(".frame-brand")).toHaveText(
			"All of this computer",
		);
		await nav("Forward");
		await expect(middle.locator("h2")).toHaveText("Bug fixes");
		await scene("a lot");
		if (width === 760) await press("Control+b");
		const click = (name) => btn(rail, name).click();
		await click("Rig pilot");
		await click("Editor");
		await click("Quick open resize fix");
		await click("Editor polish");
		await press("Alt+w");
		await click("All of this computer");
		await click("Guide pilot");
		await nav("Undo");
		await expect(middle.locator("h1")).toHaveText("Guide pilot");
		await click("Editor");
		await press("Alt+1");
		await expect(middle.locator("h1")).toHaveText("Quick open resize fix");
		await press("Alt+2");
		await expect(middle.locator("h1")).toHaveText("Editor polish");
		await press("Alt+w");
		await click("Editor polish");
		await expect(btn(top, "Undo")).toHaveCount(0);
		await click("Edit Editor");
		const filter = dialog.getByLabel("Find something to add");
		await expect(dialog).not.toContainText("Sidebar resize");
		await filter.fill("Sidebar resize");
		await expect(
			dialog.getByRole("checkbox", { name: "Sidebar resize" }),
		).toBeVisible();
		await press("Escape");
		await press("Escape");
		await expect(dialog).toHaveCount(0);
		await click("New space");
		const name = dialog.getByLabel("Name of the space");
		await name.fill("Project");
		await filter.fill("Rig pilot");
		const rig = dialog.getByRole("checkbox", {
			name: "Rig pilot",
			exact: true,
		});
		await rig.check();
		await press("Escape");
		await expect(name).toHaveValue("Project");
		await expect(filter).toHaveValue("");
		await expect(rig).toHaveCount(0);
		await dialog
			.getByRole("checkbox", { name: "Live pages", exact: true })
			.check();
		await filter.fill("Oven");
		await btn(dialog, "Take out Rig pilot").click();
		await filter.fill("Rig pilot");
		await expect(rig).toBeChecked();
		await expect(rig).toBeDisabled();
		await shot("large-editor");
		await btn(dialog, "Done").click();
		await expect(view).toContainText("Rig pilot");
		await press("Control+k");
		await query.fill("#1");
		await press("ArrowDown");
		await press("Enter");
		await expect(middle.locator("h2")).toHaveText("Rig development");
		await page.clock.install();
		await press("Alt+w");
		await expect(btn(top, "Undo")).toBeVisible();
		await page.clock.fastForward(8001);
		await expect(btn(top, "Undo")).toHaveCount(0);
		await scene("reset");
		await expect(page.locator(".pins")).toHaveCount(0);
		assert.deepEqual(errors, []);
		console.log("Frame passed", width);
		await page.close();
	}
} finally {
	await browser.close();
	await server.close();
	await rm(outDir, { recursive: true, force: true });
}
