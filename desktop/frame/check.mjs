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
		await expect(rail.locator("section")).toHaveCount(4);
		await expect(
			rail.getByRole("region", { name: "Nodes" }).locator(".rail-row"),
		).toHaveCount(63);
		await expect(top.locator("[aria-current=true]")).toHaveCount(1);
		await shot("dashboard");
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
		await link(view, "Rig pilot").scrollIntoViewIfNeeded();
		const dashboardAt = await list.evaluate((el) => el.scrollTop);
		await link(view, "Rig pilot").click();
		const field = middle.getByRole("textbox", { name: "Message" });
		await field.fill("Keep this here");
		await btn(side, "Live page sequence").click();
		await link(side.locator(".side-tree"), "Migration tests").click();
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
		await link(side.locator(".side-tree"), "Packing the shelves").click();
		const reading = side.locator(".side-reader .read-log");
		const at = await reading.evaluate((el) => {
			el.scrollTop = 35;
			return el.scrollTop;
		});
		assert(at > 0);
		await expect.poll(() => reading.evaluate((el) => el.scrollTop)).toBe(at);
		await link(side.locator(".side-tree"), "Bubble wrap order").click();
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
		await expect(link(view, "Inspect the quick open list")).toHaveCount(1);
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
		const member = link(side.locator(".side-tree"), "Migration tests");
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
		await link(middle, "Live page sequence").dblclick();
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
		await btn(middle, "Stop").click();
		await nav("Conversations");
		await btn(view, "Done Live page sequence").click();
		await expect(view.locator('.db-list [data-id="3"]')).toContainText(
			"Asks permission",
		);
		await expect(view.locator(".db-toggle")).toHaveText("For you 1");
		await btn(rail, "Migration tests").click();
		await btn(middle, "Deny").click();
		await btn(middle, "Stop").click();
		await nav("Conversations");
		await btn(view, "Done Migration tests").click();
		await btn(view, "Undo Migration tests").click();
		await expect(btn(view, "Done Migration tests")).toHaveCount(1);
		assert.deepEqual(errors, []);
		console.log("Frame passed", width);
		await page.close();
	}
} finally {
	await browser.close();
	await server.close();
	await rm(outDir, { recursive: true, force: true });
}
