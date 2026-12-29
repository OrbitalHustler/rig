import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { desktop, seedTree } from "../fixture-pages.mjs";

// "pages" uses seedTree rows. Each trusted catalog entry attaches one app to
// a node. The first absolute bundle directory is the initial release.
// {node:1, id:"counter-a", name:"Counter", default:"app"|"notes",
//  bundles:[absoluteSource,absoluteUpgrade], idleMs?:number}
// IDs are unique across attachments. View keys are primary and secondary.
export function appDesktop(t, pages, catalog) {
	const d = desktop(t, "desktop/apps/start.cjs");
	const db = seedTree(t, d.profile, d.database, pages);
	const root = join(d.profile, "apps");
	mkdirSync(root);
	writeFileSync(join(root, "catalog.json"), JSON.stringify(catalog));
	return Object.assign(d, { db, root });
}

// Playwright exposes guest targets in the same context as the two windows.
// Identify them by their native parent, even if both show the same release.
export async function guest(d, page) {
	const win = await d.native(page);
	const origin = await win.evaluate((w) =>
		w.contentView.children[0]?.webContents.getURL(),
	);
	return (
		origin?.startsWith("http://") &&
		page
			.context()
			.pages()
			.find((p) => p.url() === origin)
	);
}

export async function otherWindow(d) {
	const second = () =>
		d.windows().filter((p) => p.url().startsWith("file:"))[1];
	await expect.poll(() => !!second()).toBe(true);
	const w = second();
	w.setDefaultTimeout(4000);
	w.on("pageerror", console.error);
	await expect(w.locator("[data-pages-loaded=true]")).toBeVisible();
	return w;
}

export async function selectDocument(page, name) {
	const tree = page.locator(".document-tree");
	if (!(await tree.isVisible()))
		await page.getByRole("button", { name: "Show files", exact: true }).click();
	await tree
		.locator(":scope > button")
		.and(page.getByRole("button", { name, exact: true }))
		.click();
}
