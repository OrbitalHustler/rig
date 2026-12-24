import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";
export async function inside(visit, proof, width) {
	const p = await visit("node", width);
	const pair = p.locator(".pair:visible"),
		side = pair.locator(".side-list"),
		middle = pair.locator(".side-middle");
	const button = (root, name) =>
		root.getByRole("button", { name, exact: true });
	const region = (name) => side.getByRole("region", { name });
	const input = middle.locator("textarea");
	const hash = (value) =>
		p.evaluate((v) => {
			location.hash = v;
		}, value);
	const shot = (label) =>
		p.screenshot({ path: join(proof, `inside-${label}-${width}.png`) });
	await expect(pair.locator("nav")).toHaveText(
		"Nodes / Field guides / Coastal walks",
	);
	await expect(region("Here now").locator("article")).toHaveCount(1);
	await expect(
		region("Here now").locator(".side-worker").first(),
	).toContainText("Map review");
	const head = await side.locator(".side-head").first().boundingBox();
	assert(
		(await side.locator(".side-worker").first().boundingBox()).y >=
			head.y + head.height,
	);
	await expect(region("Finished lately")).toContainText("First edition");
	await expect(region("Moved elsewhere")).toContainText("Print layout");
	await expect(middle.locator(".node-copy h2")).toHaveCSS("font-size", "32px");
	assert(
		await middle.evaluate(() =>
			Array.from(document.fonts).some(
				(f) => f.family === "Source Serif" && f.status === "loaded",
			),
		),
	);
	await shot("node");
	await button(side, "Older · 3 conversations").click();
	const search = side.getByRole("searchbox");
	await search.fill("survey");
	await expect(region("Older").locator("article")).toHaveCount(1);
	await expect(region("Older")).toContainText("Survey records");
	await button(side, "Survey records").click();
	await expect(search).toHaveValue("survey");
	await button(side, "Survey records").click();
	await expect(region("Older").locator("article")).toHaveCount(1);
	await search.fill("nothing");
	await expect(region("Older")).toContainText("No conversations found");
	await button(side, "Hide older").click();
	await middle.getByRole("link", { name: "Open Map review" }).click();
	await expect(side.locator(".side-tree [aria-current=true]")).toContainText(
		"Map review",
	);
	await expect(middle.locator("[data-paired]")).toHaveText("Map review");
	await expect(side.locator(".side-reader [data-paired]")).toHaveText(
		"Coastal walks",
	);
	const text =
		"Check the ferry times for the coastal walk.\nUse next winter’s timetable.";
	await input.fill(text);
	await button(pair.locator("nav"), "Nodes /").click();
	const request = p
		.locator(".nodes .node-people a")
		.filter({ hasText: "Map checks" });
	await expect(request).toHaveCount(1);
	await button(p.locator(".nodes section > .node-people"), "9 more").click();
	await expect(p.locator(".nodes section > .node-people")).toContainText(
		"Cost watcher",
	);
	await button(p, "Fold Field guides").click();
	await expect(request).toHaveCount(1);
	await button(p, "Unfold Field guides").click();
	await button(p, "New conversation on Coastal walks").click();
	await expect(input).toBeFocused();
	await expect(input).toHaveValue(text);
	await button(side, "Coastal field guide").click();
	await button(side, "Deny").click();
	await button(pair.locator("nav"), "Nodes /").click();
	await expect(request).toHaveCount(0);
	await button(p, "New conversation on Coastal walks").click();
	for (const [mode, word] of [
		["deleted", "deleted"],
		["refused", "refused"],
		["lost", "lost"],
	]) {
		await hash(mode);
		await input.press("Enter");
		await expect(middle.getByRole("status")).toContainText(word);
		await expect(input).toHaveValue(text);
	}
	await shot("lost");
	await input.press("Enter");
	await button(middle, "Check launch").click();
	await expect(input).toHaveValue("");
	const title = "Check the ferry times for the";
	await expect(button(side, title)).toHaveCount(1);
	await expect(button(side, title)).toHaveAttribute("aria-expanded", "true");
	await expect(side.locator(".read-log")).toContainText(
		"Use next winter’s timetable.",
	);
	await expect(middle.locator("h2")).toHaveText("Coastal walks");
	await shot("started");
	await hash("pending");
	await input.fill("Inspect the pier");
	await input.press("Enter");
	await expect(middle.getByRole("status")).toContainText("pending");
	await input.press("Enter");
	await expect(button(side, "Inspect the pier")).toHaveCount(0);
	await button(middle, "Start another").click();
	await expect(button(side, "Inspect the pier")).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	await hash("");
	await input.fill("Proof the map");
	await button(middle, "Send first message").click();
	await expect(button(side, "Proof the map")).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	assert(
		await pair.evaluate((el) =>
			Array.from(
				el.querySelectorAll(".side-name,.side-list,.node-copy,.node-start"),
			).every((e) => e.scrollWidth <= e.clientWidth + 1),
		),
	);
	await button(side, "Older · 3 conversations").click();
	const last = button(side, "Retired footpaths");
	await last.click();
	await side.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await last.dblclick();
	await expect(middle.locator("h1")).toHaveText("Retired footpaths");
	await p.close();
	console.log("Node interior passed", width);
}
