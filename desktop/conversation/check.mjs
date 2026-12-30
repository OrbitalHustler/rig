import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { build, preview } from "vite";
import { beside } from "../beside/check.mjs";
import { files } from "../nodes/files-check.mjs";
import { inside } from "../nodes/inside-check.mjs";
import { questions } from "../questions/check.mjs";
import { writing } from "../writing/check.mjs";

const proof = resolve(process.argv[2] ?? "artifacts/conversation");
const outDir = await mkdtemp(join(tmpdir(), "rig-conversation-"));
const config = {
	root: "desktop",
	configFile: resolve("vite.config.ts"),
	logLevel: "warn",
	build: {
		outDir,
		emptyOutDir: true,
		rolldownOptions: { input: resolve("desktop/conversation/index.html") },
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
const root = `${server.resolvedUrls.local[0]}conversation/`;
const errors = [];
async function visit(scene, width = 1440) {
	const p = await browser.newPage({ viewport: { width, height: 1000 } });
	if (scene === "node")
		await p.addInitScript(() => {
			window.pages = {
				models: async (provider) => ({
					models: [{ id: provider, name: provider, efforts: [] }],
				}),
			};
		});
	p.on("pageerror", (e) => errors.push(e.message));
	p.on("console", (m) => {
		if (["warning", "error"].includes(m.type())) errors.push(m.text());
	});
	await p.goto(scene ? `${root}?scene=${scene}` : root);
	await p
		.locator(scene === "node" || scene === "files" ? ".node-page" : ".read-log")
		.waitFor();
	await p.evaluate(() => document.fonts.ready);
	return p;
}
async function metrics(scene) {
	const page = await visit(scene);
	const log = page.locator(".read-log");
	const first = await log.evaluate(async (el) => {
		await new Promise((r) =>
			requestAnimationFrame(() => requestAnimationFrame(r)),
		);
		return {
			ready: performance.now(),
			bottom: el.scrollHeight - el.scrollTop - el.clientHeight,
			entries: el.querySelectorAll(".read-entry").length,
		};
	});
	assert(first.bottom < 2);
	await page.waitForFunction(
		() => performance.getEntriesByName("first-contentful-paint").length,
	);
	first.paint = await page.evaluate(
		() => performance.getEntriesByName("first-contentful-paint")[0].startTime,
	);
	if (scene === "long") assert(first.entries < 100);
	if (scene === "all") assert(first.entries > 4000);

	if (scene === "commands") {
		await page.getByRole("button", { name: /Ran 500 commands/ }).click();
		await expect(page.locator(".work-step")).toHaveCount(500);
		await expect(page.locator(".work-tools button")).toHaveText([
			"All 500",
			"Failed 18",
		]);
	}
	const stats = await page
		.locator(scene === "commands" ? ".work-scroll" : ".read-log")
		.evaluate(async (el) => {
			const times = [];
			const start = el.scrollHeight;
			for (let i = 0; i < 61; i++) {
				await new Promise((r) => requestAnimationFrame(r));
				times.push(performance.now());
				el.scrollTop += el.classList.contains("work-scroll") ? 175 : -360;
			}
			const gaps = times
				.slice(1)
				.map((v, i) => v - times[i])
				.sort((a, b) => a - b);
			return {
				scrollMs: times.at(-1) - times[0],
				p95: gaps[56],
				max: gaps.at(-1),
				top: el.scrollTop,
				loaded: el.scrollHeight > start,
			};
		});
	if (scene === "long") assert(stats.loaded);
	console.log(scene, JSON.stringify({ ...first, ...stats }));
	await page.close();
}
const shot = (page, name) =>
	page.screenshot({ path: join(proof, `${name}.png`) });
const y = async (locator) => (await locator.boundingBox()).y;
const bottom = (locator) =>
	locator.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
async function reading(width) {
	const p = await visit("sample", width);
	const log = p.locator(".read-log");
	const suffix = width === 760 ? "-narrow" : "";
	await expect.poll(() => bottom(log)).toBeLessThan(2);
	await expect(
		log.getByRole("cell", { name: "East Pier", exact: true }),
	).toHaveCount(1);
	await expect(
		log.locator(".read-by").filter({ hasText: "Map checks" }),
	).toHaveCount(3);
	const print = log.getByRole("link", { name: "Open Print layout" });
	await expect(print.getByRole("img")).toHaveAccessibleName(/Claude, Working/);
	await shot(p, `reader${suffix}`);
	const line = p.locator(".work-toggle").filter({ hasText: "36 commands" });
	await line.evaluate((el) => el.scrollIntoView({ block: "center" }));
	const pos = await y(line);
	const arrow = line.locator("svg");
	const closed = await arrow.boundingBox();
	await line.click();
	const box = p.locator(".work-panel");
	await expect(box).toBeVisible();
	assert((await box.boundingBox()).height <= 290);
	assert(Math.abs((await y(line)) - pos) < 2);
	assert.deepEqual(await arrow.boundingBox(), closed);
	assert.equal(
		await box
			.locator(".work-scroll")
			.evaluate(
				(el) => el.clientHeight % el.querySelector(".work-step").offsetHeight,
			),
		0,
	);
	await shot(p, `list${suffix}`);
	const list = box.locator(".work-scroll");
	await list.evaluate((el) => {
		el.scrollTop = 110;
	});
	const command = list.locator("button").filter({ hasText: "failed" }).first();
	await command.focus();
	const kept = await list.evaluate((el) => el.scrollTop);
	await p.keyboard.press("Enter");
	await expect(box.locator("pre")).toContainText("Failed · missing");
	assert.equal((await box.locator("pre").textContent()).split("\n").length, 40);
	assert(Math.abs((await y(line)) - pos) < 2);
	await shot(p, `output${suffix}`);
	await box.getByText("201 earlier lines").click();
	await expect(box.locator("pre")).toContainText("Route 1 /");
	await box.getByLabel("Next step").click();
	await box.getByLabel("Previous step").click();
	await box.getByText("All steps").click();
	await expect(command).toBeFocused();
	assert.equal(await list.evaluate((el) => el.scrollTop), kept);
	await box.getByRole("button", { name: "Failed 2" }).click();
	await expect(list.locator("button")).toHaveCount(2);
	await line.click();
	await expect(box).toHaveCount(0);
	assert(Math.abs((await y(line)) - pos) < 2);
	await log.evaluate((el) => {
		el.scrollTop = el.scrollHeight - 1300;
	});
	await expect(p.locator(".read-latest")).toBeVisible();
	const top = await log.evaluate((el) => el.scrollTop);
	const anchor = log.locator(".read-entry").last();
	const at = await y(anchor);
	await p.evaluate(() => {
		location.hash = "write";
	});
	await expect(p.locator("[data-writing=true]")).toContainText(
		"The three checks",
	);
	assert.equal(await log.evaluate((el) => el.scrollTop), top);
	await p.evaluate(() => {
		location.hash = "finish";
	});
	await expect(p.locator(".read-status")).toContainText("Finished");
	assert.equal(await log.evaluate((el) => el.scrollTop), top);
	assert(Math.abs((await y(log.locator(".read-entry").nth(-2))) - at) < 2);
	await p.locator(".read-latest").click();
	await expect.poll(() => bottom(log)).toBeLessThan(2);
	await expect(p.getByText(/both names for the landing/)).toBeInViewport();
	await print.click();
	await expect(p.locator("h1:visible")).toHaveText("Print layout");
	await p.getByRole("button", { name: /Back/ }).click();
	await expect(p.locator("h1:visible")).toHaveText("Coastal field guide");
	await p.close();
}
async function follow() {
	const p = await visit("sample", 760);
	const line = p.locator(".work-toggle").filter({ hasText: "36 commands" });
	const before = await y(line);
	await line.click();
	await expect(p.locator(".read-latest")).toBeVisible();
	await p.evaluate(() => {
		location.hash = "write";
	});
	await expect(p.locator("[data-writing=true]")).toContainText("checks");
	assert(Math.abs((await y(line)) - before) < 2);
	await line.click();
	await p.locator(".read-latest").click();
	await expect.poll(() => bottom(p.locator(".read-log"))).toBeLessThan(2);
	await p.close();
	const demo = await visit(null, 760);
	await expect(demo.locator("[data-writing=true]")).toBeVisible();
	await demo.getByRole("link", { name: "Open Map checks" }).last().click();
	await demo.getByRole("link", { name: "Open Coastal field guide" }).click();
	await expect(demo.locator(".read-status:visible")).toContainText("Finished", {
		timeout: 12000,
	});
	await expect(demo.getByText(/both names for the landing/)).toBeInViewport();
	await demo.close();
}
async function paging() {
	const p = await visit("long");
	const prev = p.locator(".read-entry").first();
	const key = await prev.getAttribute("data-entry");
	const top = await p.locator(".read-log").evaluate((el) => {
		el.scrollTop = 50;
		return el.querySelector(".read-entry").getBoundingClientRect().top;
	});
	await expect(prev).not.toHaveAttribute("data-entry", key);
	const after = await p.evaluate(
		(key) =>
			Array.from(document.querySelectorAll(".read-entry"))
				.find((el) => el.dataset.entry === key)
				.getBoundingClientRect().top,
		key,
	);
	assert(Math.abs(after - top) < 2, `${top} -> ${after}`);
	await expect(p.getByText("Cut off", { exact: true }).first()).toBeAttached();
	const deep = await p.locator(".read-log").evaluate(async (el) => {
		const delays = [];
		let drift = 0;
		while (el.hasAttribute("data-earlier")) {
			const before = el.querySelector(".read-entry");
			el.scrollTop = 0;
			const y = before.getBoundingClientRect().top;
			const start = performance.now();
			while (el.querySelector(".read-entry") === before) {
				if (performance.now() - start > 3000)
					throw Error("Earlier history did not load");
				await new Promise(requestAnimationFrame);
			}
			drift = Math.max(drift, Math.abs(before.getBoundingClientRect().top - y));
			delays.push(performance.now() - start);
		}
		delays.sort((a, b) => a - b);
		return {
			pages: delays.length,
			p95: delays[Math.ceil(delays.length * 0.95) - 1],
			max: delays.at(-1),
			drift,
		};
	});
	console.log("remaining pages", JSON.stringify(deep));
	assert(deep.drift < 2);
	await expect(prev).toHaveAttribute(
		"data-entry",
		JSON.stringify(["t0", "start"]),
	);
	await p.close();
}
try {
	for (const width of [1440, 760]) await beside(visit, proof, width);
	for (const width of [1440, 760]) await inside(visit, proof, width);
	for (const width of [1440, 760]) await files(visit, proof, width);
	for (const width of [1440, 760]) await questions(visit, proof, width);
	for (const width of [1440, 760]) await writing(visit, proof, width);
	for (const width of [1440, 760]) {
		await reading(width);
		const recorded = await visit("private", width);
		await expect(recorded.locator(".read-log")).toContainText(
			"Measure the north pier.",
		);
		await expect(recorded.locator(".read-log")).toContainText(
			"The north pier is 14 metres long.",
		);
		await expect(recorded.locator(".read-log")).not.toContainText(
			"North pier: 14 metres",
		);
		await recorded.locator(".work-toggle").click();
		await recorded.locator(".work-step").click();
		await expect(recorded.locator(".work-scroll pre")).toHaveText(
			"North pier: 14 metres",
		);
		await recorded.screenshot({ path: join(proof, `private-${width}.png`) });
		await recorded.close();
	}
	const short = await visit("long", 760);
	await short.setViewportSize({ width: 760, height: 360 });
	await short.locator('[data-entry*="t1991"] .work-toggle').click();
	const panel = short.locator(".work-panel");
	await expect(panel.locator(".work-step")).toHaveCount(6);
	await expect(panel.locator(".work-tools")).toHaveCount(0);
	const height = (await panel.boundingBox()).height;
	assert.equal(
		await panel
			.locator(".work-scroll")
			.evaluate(
				(el) => el.clientHeight % el.querySelector(".work-step").offsetHeight,
			),
		0,
	);
	await panel.locator(".work-step").last().click();
	await expect(panel.getByText("All steps")).toBeVisible();
	assert.equal((await panel.boundingBox()).height, height);
	await short.close();
	await paging();
	await follow();
	const p = await visit("extras", 380);
	await p.locator(".work-toggle").click();
	await p.locator(".work-step").click();
	await expect(p.getByText("Output unavailable")).toBeVisible();
	await expect(p.getByText(/Image unavailable/)).toBeVisible();
	await p.close();
	const stream = await visit("sample#write", 380);
	await expect(stream.locator("[data-writing=true]")).toContainText(
		"checks passed",
	);
	await expect.poll(() => bottom(stream.locator(".read-log"))).toBeLessThan(2);
	await stream.close();
	for (let run = 0; run < Number(process.env.RUNS ?? 1); run++) {
		for (const name of ["all", "long", "commands"]) await metrics(name);
	}
	assert.deepEqual(errors, []);
} finally {
	await browser.close();
	await server.close();
	await rm(outDir, { recursive: true, force: true });
}
