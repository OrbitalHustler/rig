import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { build, preview } from "vite";

const proof = resolve(process.argv[2] ?? "artifacts/nodes");
const outDir = await mkdtemp(join(tmpdir(), "rig-nodes-"));
const config = {
	root: "desktop",
	configFile: resolve("vite.config.ts"),
	logLevel: "warn",
	build: {
		outDir,
		emptyOutDir: true,
		rolldownOptions: { input: resolve("desktop/nodes/index.html") },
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
		await page.goto(`${server.resolvedUrls.local[0]}nodes/`);
		const button = (name) => page.getByRole("button", { name, exact: true });
		const snapshot = (name) =>
			page.screenshot({ path: join(proof, `${name}-${width}.png`) });
		const item = (name) =>
			page.locator(".node-title a").filter({ hasText: name });
		const branch = (name) =>
			page.locator("li").filter({
				has: page.getByRole("button", {
					name: `New conversation on ${name}`,
					exact: true,
				}),
			});
		await expect(page.locator("li")).toHaveCount(63);
		await page.evaluate(() => document.fonts.ready);
		await item("Rig development").hover();
		await snapshot("tree");
		const marker = (name) =>
			page
				.locator(".node-people a")
				.filter({ hasText: name })
				.first()
				.locator(".db-badge i");
		await expect(marker("Guide pilot")).toHaveCSS(
			"background-color",
			"rgba(0, 0, 0, 0)",
		);
		await expect(marker("Guide pilot")).toHaveCSS("border-top-style", "solid");
		await expect(marker("Move pilot")).toHaveCSS(
			"background-color",
			"rgb(95, 191, 138)",
		);
		const colors = await page
			.locator(".node-people a")
			.evaluateAll((links) =>
				links.map((a) => [
					Number(a.hash.split("/")[1]),
					getComputedStyle(a.querySelector(".db-badge > span")).backgroundColor,
				]),
			);
		const byId = new Map(colors);
		assert(byId.has(30) && byId.has(31));
		for (const [id, color] of colors) {
			assert.equal(byId.get(id), color);
			const other = byId.get(id + 1);
			if (!other) continue;
			const rgb = (s) => s.match(/\d+/g).map(Number);
			assert(
				Math.max(...rgb(color).map((c, i) => Math.abs(c - rgb(other)[i]))) > 30,
			);
		}
		await expect(branch("Live pages")).toContainText("Migration tests");
		await expect(branch("Rig development")).toContainText("2 questions");
		await expect(page.getByText("Trip planning")).toHaveCount(0);
		await expect(page.getByText("Address change", { exact: true })).toHaveCount(
			6,
		);
		await expect(branch("Wine glasses")).toContainText("Bubble wrap order");
		await item("Wine glasses")
			.first()
			.evaluate((el) => el.scrollIntoView({ block: "center" }));
		await snapshot("deep");
		await button("Fold Shelves").click();
		await button("Fold House move").click();
		const move = branch("House move");
		for (const text of [
			"10 questions",
			"Asks permission",
			"Year planner",
			"20 to do",
			"32 inside",
			"Compare every moving company",
		])
			await expect(move).toContainText(text);
		await move.evaluate((el) => el.scrollIntoView({ block: "center" }));
		await snapshot("folded");
		await expect(
			move.getByText("Finished", { exact: true }).last(),
		).toBeVisible();
		assert(
			await move
				.locator(".node-people small")
				.evaluateAll((labels) =>
					labels.every(
						(el) =>
							el.clientHeight <=
							parseFloat(getComputedStyle(el).lineHeight) + 1,
					),
				),
		);
		await move.getByRole("button", { name: /\d+ more/ }).click();
		await expect(move.getByText("Address change")).toHaveCount(1);
		const output = page.locator("output");
		await expect(output).toHaveCount(0);
		let count = 0;
		async function destination(id) {
			await expect(output).toHaveAttribute("data-target", id);
			await expect(output).toHaveAttribute("data-count", String(++count));
		}
		await move.getByText("Bubble wrap order").click();
		await destination("63");
		await expect(output).toContainText("Open conversation · Bubble wrap order");
		await button("Close").click();
		await button("Unfold House move").click();
		await expect(button("Unfold Shelves")).toHaveCount(1);
		await button("Unfold Shelves").click();
		await button("Fold New kitchen").click();
		await expect(branch("New kitchen")).toContainText("8 to do");
		const house = branch("House move");
		await house.evaluate((el) => el.scrollIntoView({ block: "center" }));
		const tasks = await house.getByText("20 to do").boundingBox();
		await page.mouse.click(
			tasks.x + tasks.width / 2,
			tasks.y + tasks.height / 2,
		);
		await destination("21");
		await expect(output).toContainText("Open node · House move");
		const blank = await house.boundingBox();
		await page.keyboard.down("Control");
		await page.mouse.click(blank.x + blank.width / 2, blank.y + 10);
		await page.keyboard.up("Control");
		await destination("21");
		await expect(output).toContainText("Background tab · House move");
		await item("House move").click({ button: "middle" });
		await destination("21");
		await expect(output).toContainText("Background tab · House move");
		await item("House move").click();
		await destination("21");
		await expect(output).toContainText("Open node · House move");
		const start = button("New conversation on House move");
		await start.focus();
		await expect(start).toHaveCSS("opacity", "1");
		await start.press("Enter");
		await destination("21");
		await expect(output).toContainText("New conversation on · House move");
		await button("Close").click();
		const loose = page.locator("section > .node-people");
		await loose.getByRole("button", { name: "6 more" }).click();
		await expect(loose.locator("a")).toHaveCount(10);
		assert.deepEqual(
			await page
				.locator("li, section, .node-people")
				.evaluateAll((els) =>
					els
						.filter((el) => el.scrollWidth > el.clientWidth + 1)
						.map((el) => el.textContent),
				),
			[],
		);
		assert.deepEqual(errors, []);
		await page.close();
		console.log("Nodes passed", width);
	}
} finally {
	await browser.close();
	await server.close();
	await rm(outDir, { recursive: true, force: true });
}
