import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";

export async function files(visit, proof, width) {
	const page = await visit("files", width);
	const node = page.locator(".side-middle:visible .node-page");
	const tree = node.locator(".document-tree");
	const button = (name) => node.getByRole("button", { name, exact: true });
	const narrow = width < 1100;
	const reveal = async () => {
		if (narrow) await button("Show files").click();
	};
	const shot = (name) =>
		page.screenshot({ path: join(proof, `files-${name}-${width}.png`) });
	const chat = node.locator(".node-start textarea");
	await expect(tree).toBeVisible({ visible: !narrow });
	await shot("start");
	await chat.fill("Check the crossing");
	await button("Edit").click();
	await node
		.getByLabel("Markdown")
		.fill("## Pending changes\n\nMeet at the north pier.");
	await button("Preview").click();
	await reveal();
	const pins = button("History");
	const before = await pins.boundingBox();
	const scroll = tree.locator(".folder-scroll");
	const distance = await scroll.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
		return el.scrollTop;
	});
	assert(distance > 0);
	assert.deepEqual(await pins.boundingBox(), before);
	await scroll.evaluate((el) => {
		el.scrollTop = 0;
	});
	if (narrow)
		assert((await tree.locator(".file-heading").boundingBox()).height < 60);
	await shot("list");
	await button("north-pier.md").click();
	await expect(node.locator(".file-view h3").first()).toHaveText("North pier");
	await reveal();
	await button("ferry.log").click();
	await expect(node.locator(".file-view pre")).toContainText("departed");
	await reveal();
	await button("map.bin").click();
	await expect(node.locator(".file-view")).toContainText("Binary file");
	await reveal();
	await pins.click();
	await expect(node.locator(".addition").first()).toBeVisible();
	await shot("history");
	const rows = node.locator(".history-list button");
	await expect(rows).toHaveText([
		/Current/,
		/Journal.*Map review/,
		/Note.*Created/,
	]);
	await rows.nth(1).click();
	await expect(node.locator(".journal-detail")).toContainText("boardwalk");
	await expect(button("Bring back")).toHaveCount(0);
	await shot("journal");
	await rows.last().click();
	await expect(button("Bring back")).toBeVisible();
	await button("Close").click();
	await expect(node.locator(".document-preview")).toContainText(
		"Pending changes",
	);
	await expect(chat).toHaveValue("Check the crossing");
	if (narrow) {
		await reveal();
		await page.keyboard.press("Escape");
	} else await button("Hide files").click();
	await expect(tree).toBeHidden();
	await button("Show files").click();
	await expect(tree).toBeVisible();
	await page.close();
}
