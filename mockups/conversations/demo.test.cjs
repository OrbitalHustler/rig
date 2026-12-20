const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const { copyFileSync, mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { pathToFileURL } = require("node:url");
const { test } = require("node:test");

test("standalone conversation layouts", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rig-conversations-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const files = [
		"index.html",
		"preview.js",
		"icons.js",
		"work.js",
		"desktop.css",
		"tab-bar.css",
		"preview.css",
	];
	for (const file of files)
		copyFileSync(join(__dirname, file), join(dir, file));
	const base = pathToFileURL(join(dir, "index.html")).href;
	const browser = await chromium.launch({
		headless: true,
		executablePath: process.env.CHROMIUM_PATH,
	});
	t.after(() => browser.close());
	const p = await browser.newPage({ offline: true });
	p.setDefaultTimeout(5000);
	const errors = [];
	p.on("pageerror", (e) => errors.push(String(e)));
	p.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text());
	});
	p.on("request", (r) => {
		if (!r.url().startsWith(pathToFileURL(`${dir}/`).href))
			errors.push(r.url());
	});
	const snap = async (name) => {
		if (!process.env.SCREENSHOT_DIR) return;
		await p.mouse.move(0, 0);
		await p.screenshot({
			path: join(process.env.SCREENSHOT_DIR, `${name}.png`),
		});
	};
	const loc = (s) => p.locator(s);
	const button = (name) => p.getByRole("button", { name, exact: true });
	const click = (name) => button(name).first().click();
	const act = (a) => loc(`[data-do="${a}"]:visible`).first().click();
	for (const width of [1440, 1280, 1024, 780, 390]) {
		await p.setViewportSize({ width, height: width === 1440 ? 940 : 810 });
		for (const mode of ["list", "panel", "inline"]) {
			await p.goto("about:blank");
			await p.goto(`${base}#${mode}/busy`);
			if (width > 950)
				assert.equal(
					await p
						.locator("nav .page svg")
						.first()
						.evaluate((t) => t.getBoundingClientRect().width),
					14,
				);
			await loc(".item").first().waitFor();
			if (width === 1440 || width === 780)
				await snap(mode + (width === 1440 ? "-busy" : "-narrow"));
			const clipped = await p
				.locator(
					"button, main, .document, .paper, .rail, .heading, .item, .layout, #lab",
				)
				.evaluateAll((elements) =>
					elements
						.filter((el) => el.scrollWidth > el.clientWidth + 1)
						.map((el) => el.outerHTML.slice(0, 80)),
				);
			assert.deepEqual(clipped, [], `${mode} at ${width}`);
		}
	}
	for (const width of [1440, 780, 390]) {
		await p.setViewportSize({ width, height: width === 1440 ? 940 : 810 });
		for (const mode of ["list", "panel", "inline"]) {
			console.log(mode, width);
			await p.goto("about:blank");
			await p.goto(`${base}#${mode}/today`);
			if (width === 1440) await snap(`${mode}-today`);
			await act("busy");
			await click("Open Network trace");
			assert.match(await loc("dialog").textContent(), /Both requests/);
			await click("Close");
			await click("Quick reply to Failure cases");
			await loc("textarea:visible").fill(
				"Yes, sign out both tabs on revocation.",
			);
			if (width === 780) await snap(`${mode}-reply`);
			await act("go:9");
			await act("go:4");
			await act("reply:101");
			assert.match(await loc("textarea:visible").inputValue(), /Yes/);
			await act("send:101");
			await act("go:101");
			assert.match(await loc(".history").textContent(), /Yes/);
			if (width === 1440 && mode === "inline") await snap("conversation");
			await act("close:101");
			await act("go:4");
			await button("Open Refresh lock").click({ button: "right" });
			await click("Inspect links");
			if (width === 1440 && mode === "inline") await snap("linked-agents");
			await loc('dialog [data-do="go:107"]').click();
			await act("menu:107");
			await act("pause:107");
			assert.match(await loc("dialog").textContent(), /Resume watcher/);
			await click("Close");
			await act("go:4");
			if (mode === "panel") {
				await click("Hide conversations");
				if (width === 780) await snap("collapsed");
			}
			await loc('[data-note="0"]').fill("Local draft <b>plain</b>");
			await act("go:9");
			await act("go:4");
			assert.equal(
				await loc('[data-note="0"]').textContent(),
				"Local draft <b>plain</b>",
			);
			if (mode === "panel") await click("Show conversations");
			await act("go:102");
			await loc("article").last().click({ button: "right" });
			await p.getByLabel("Instructions").fill("Try three tabs");
			await act("start:102");
			assert.match(await loc(".thread").textContent(), /Try three tabs/);
			await act("watch:110");
			await act("attach:110");
			await click("Close");
			await act("today");
			await act("search");
			await p.getByLabel("Search", { exact: true }).fill("Release");
			await p.keyboard.press("Enter");
			assert.equal(await loc(".paper input").inputValue(), "Release notes");
			assert.deepEqual(errors, []);
		}
	}
	await p.goto("about:blank");
	await p.setViewportSize({ width: 1440, height: 940 });
	await p.goto(base);
	await act("busy");
	await act("all");
	assert.equal(await p.locator(".items section").count(), 9);
	await act("reply:101");
	await p.locator("textarea").fill("Reply across layouts");
	await act("panel");
	await act("reply:101");
	assert.equal(
		await p.locator("textarea").inputValue(),
		"Reply across layouts",
	);
	await act("togglePanel");
	assert.equal(await p.locator(".rail").count(), 0);
	await act("inline");
	await p.getByText("View all").click();
	await p.locator('dialog [data-do="reply:103"]').click();
	await p.locator("dialog textarea").fill("On reload");
	await p.keyboard.press("Control+Enter");
	assert.match(await p.locator("footer").textContent(), /Offline recovery/);
	await act("list");
	await act("reply:102");
	await p.locator("textarea").fill("Repeat the test");
	await act("send:102");
	await act("result:102");
	assert.match(await p.locator("dialog").textContent(), /Network trace/);
	await act("dismiss");
	await act("new");
	await p.getByLabel("Instructions").fill("Explore timeout");
	await act("start:0");
	assert.match(await p.locator("h1").first().textContent(), /Explore timeout/);
	await act("terminal:110");
	assert.match(await p.locator("dialog").textContent(), /Explore timeout/);
	await act("dismiss");
	await act("inline");
	await act("fold:2");
	await act("create:2");
	await p.getByLabel("Page title").fill("Regression");
	await p.keyboard.press("Enter");
	await p.keyboard.type("No leading newline");
	assert.equal(
		await p.locator("[data-note]").textContent(),
		"No leading newline",
	);
	assert.deepEqual(errors, []);
});
