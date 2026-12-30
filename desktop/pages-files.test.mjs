import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import {
	desktop,
	desktopCheckout,
	seedTree,
	sharedEditor,
} from "./fixture-pages.mjs";

test("Files keeps the note, draft and selected path through changes and node switches", async (t) => {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const preload = join(checkout, "desktop/preload.cjs");
	writeFileSync(
		preload,
		readFileSync(preload, "utf8").replace(
			'ipcRenderer.invoke("nodeFiles", request)',
			`ipcRenderer.invoke("nodeFiles", request).then(async result=>{
 if(request.prepare&&!document.body.dataset.lost){document.body.dataset.lost="yes";throw Error("lost acknowledgement")}
 if(request.selected==="late.log"){document.body.dataset.late="pending";await new Promise(done=>setTimeout(done,800));document.body.dataset.late="done"}
 return result})`,
		),
	);
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	const w = await d.launch(d.profile, undefined, [1600, 900]);
	const button = (name) => w.getByRole("button", { name, exact: true });
	const folder = join(d.profile, "nodes/1");
	await d.create();
	await d.title().fill("Coastal walks");
	await d.body().fill("# My own note");
	await d.saved();
	await button("Show files").click();
	await expect(button("Create folder")).toBeVisible();
	assert(!existsSync(folder));
	await button("Create folder").click();
	await expect(button("Retry creation")).toBeVisible();
	await expect(button("Copy folder path")).toHaveCount(0);
	assert(existsSync(folder));
	await button("Retry creation").click();
	await expect(button("Copy folder path")).toHaveAttribute("title", folder);
	await button("Copy folder path").click();
	await expect(button("Copy folder path")).toHaveText("Copied");
	const routes = join(folder, "routes");
	mkdirSync(routes);
	const file = join(routes, "north.md");
	writeFileSync(
		file,
		"# North pier\n\nStart here.\n\n<script>document.title='unsafe'</script>\n\n![map](https://example.invalid/map.png)",
	);
	writeFileSync(join(folder, "README.md"), "## A real file");
	writeFileSync(join(folder, "late.log"), "First node only");
	writeFileSync(join(folder, "empty.txt"), "");
	writeFileSync(join(folder, "data.bin"), Buffer.from([0, 2]));
	const denied = join(folder, "denied.log");
	writeFileSync(denied, "private");
	chmodSync(denied, 0);
	symlinkSync(d.database, join(folder, "outside"));
	await w.locator(".make-conversation").click();
	const chat = w.locator(".ready-chat textarea");
	await chat.fill("Check the tide");
	await w
		.locator(".document-tree summary")
		.filter({ hasText: "routes" })
		.click();
	await button("north.md").click();
	const fileView = w.locator(".file-view");
	await expect(fileView.locator("h3")).toHaveText("North pier");
	await expect(fileView.locator("script,img")).toHaveCount(0);
	writeFileSync(
		file,
		"# North pier\n\nStart at the slipway beside the lifeboat station. Follow the blue markers past the cottages.\n\n## Low tide only\n\nTake the upper path when the causeway is covered.",
	);
	await expect(fileView).toContainText("Low tide only");
	await d.shot("files-real");
	writeFileSync(join(routes, "next"), "# South pier");
	renameSync(join(routes, "next"), file);
	await expect(fileView).toHaveText("South pier");
	for (const [name, text] of [
		["README.md", "A real file"],
		["empty.txt", "Empty file"],
		["data.bin", "Binary"],
		["denied.log", "unavailable"],
		["outside", "unavailable"],
	]) {
		await button(name).click();
		await expect(fileView).toContainText(text);
	}
	await button("Note").click();
	await expect(d.body()).toContainText("My own note");
	await expect(chat).toHaveValue("Check the tide");
	await button("late.log").click();
	await expect(w.locator("body")).toHaveAttribute("data-late", "pending");
	await d.create();
	await d.title().fill("Other node");
	await expect(w.locator("body")).toHaveAttribute("data-late", "done");
	await expect(w.locator(".node-documents")).not.toContainText(
		"First node only",
	);
	await d.resize(760, 800);
	await button("Show files").click();
	await expect(button("Create folder")).toBeVisible();
	await d.shot("files-narrow");
	await w.keyboard.press("Escape");
	await expect(button("Show files")).toBeVisible();
	await d.close();
});

test("a leased file cannot stall saves and recovers on refresh", async (t) => {
	const d = sharedEditor(t);
	seedTree(t, d.profile, d.database, [[1, "a", "North", "", null]]);
	const folder = join(d.profile, "nodes/1");
	mkdirSync(folder, { recursive: true });
	const path = join(folder, "route.log");
	writeFileSync(path, "ready");
	const lease = spawn("/usr/bin/python3", [
		"-I",
		"-c",
		`import fcntl,signal,sys
signal.signal(signal.SIGIO, signal.SIG_IGN)
f=open(sys.argv[1],"r+")
fcntl.fcntl(f,fcntl.F_SETLEASE,fcntl.F_WRLCK)
print("ready",flush=True)
sys.stdin.readline()`,
		path,
	]);
	t.after(() => lease.stdin.end());
	assert.equal(
		String(
			(
				await once(lease.stdout, "data", { signal: AbortSignal.timeout(3000) })
			)[0],
		).trim(),
		"ready",
	);
	const w = await d.launch(d.profile, undefined, [1600, 900]);
	await w.locator("#page-1").click();
	await w.getByText("route.log", { exact: true }).first().click();
	await expect(w.locator(".file-view")).toContainText("unavailable", {
		timeout: 2000,
	});
	await d.title().fill("Saved during lease");
	await d.saved();
	await new Promise((done) => setTimeout(done, 5100));
	await expect(w.locator(".file-view")).toContainText("unavailable");
	await d.title().fill("Confirmed after five seconds");
	await d.saved();
	lease.stdin.end();
	await expect(w.locator(".file-view")).toHaveText("ready");
	await d.close();
});

test("folder refresh releases missing paths and title Enter always edits the note", async (t) => {
	const d = sharedEditor(t);
	seedTree(t, d.profile, d.database, [[1, "a", "One", "My draft", null]]);
	const root = join(d.profile, "nodes/1");
	mkdirSync(root, { recursive: true });
	const dirs = Array.from({ length: 32 }, (_, i) => `day-${i}`);
	for (const dir of dirs) mkdirSync(join(root, dir));
	const md = join(root, "routes.md");
	const dense = `${"a|".repeat(100)}\n${"---|".repeat(100)}\n${"x|\n".repeat(100)}`;
	writeFileSync(md, dense);
	const w = await d.launch(d.profile, undefined, [1600, 900]);
	await w.locator("#page-1").click();
	const file = w.locator('[title="routes.md"]');
	await file.click();
	const source = w.locator(".file-view pre");
	await expect(source).toHaveText(dense);
	writeFileSync(md, "Path | Name\n---|---\n1|North pier");
	await w.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(w.locator(".file-view td").last()).toHaveText("North pier");
	writeFileSync(md, dense);
	await expect(source).toHaveText(dense);
	for (const text of ["from file", "from preview"]) {
		if (text === "from preview")
			await w.getByRole("button", { name: "Preview", exact: true }).click();
		await d.title().press("Enter");
		await expect(d.body()).toBeFocused();
		await w.keyboard.insertText(text);
		await expect(d.title()).toHaveValue("One");
		await expect(d.body()).toContainText(text);
	}
	const tree = w.locator(".document-tree");
	await tree.locator("summary").evaluateAll((elements) => {
		for (const el of elements) el.click();
	});
	await expect(tree.getByText("Collapse all")).toBeVisible();
	const archive = join(root, "archive");
	mkdirSync(archive);
	for (const dir of dirs) renameSync(join(root, dir), join(archive, dir));
	writeFileSync(join(archive, "new.log"), "ready");
	await tree.getByText("archive", { exact: true }).click();
	await tree.getByText("new.log", { exact: true }).click();
	await expect(w.locator(".file-view")).toHaveText("ready");
	chmodSync(archive, 0);
	try {
		await w.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect(tree).toContainText("Cannot open folder");
		await expect(w.locator(".file-view")).toContainText("unavailable");
	} finally {
		chmodSync(archive, 0o700);
	}
	await w.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(tree.getByText("new.log", { exact: true })).toBeVisible();
	await expect(w.locator(".file-view")).toHaveText("ready");
	await d.close();
});

test("Files rich previews", async (t) => {
	const d = desktop(t);
	const w = await d.launch(d.profile, undefined, [1600, 900]);
	const button = (name) => w.getByRole("button", { name, exact: true });
	await d.create();
	await d.title().fill("Prototype");
	await d.saved();
	const folder = join(d.profile, "nodes/1");
	mkdirSync(folder, { recursive: true });
	writeFileSync(
		join(folder, "page.HTML"),
		`<!doctype html><main>Static</main><script>
localStorage.note="Temporary";
document.querySelector("main").textContent=[localStorage.note,typeof window.pages,window.origin].join(" ");
</script>`,
	);
	writeFileSync(
		join(folder, "image.png"),
		await w.screenshot({
			clip: { x: 0, y: 0, width: 100, height: 64 },
			scale: "css",
		}),
	);
	await button("Show files").click();
	await button("page.HTML").click();
	const frame = w.frameLocator(".file-view iframe");
	const main = frame.locator("main");
	await expect(main).toHaveText("Static");
	await button("Source").click();
	await expect(w.locator(".file-view pre")).toContainText(
		"<main>Static</main>",
	);
	await button("Preview").click();
	await button("Run scripts").click();
	await expect(main).toHaveText("Temporary undefined null");
	assert.equal(await w.evaluate(() => localStorage.note), undefined);
	await button("Stop scripts").click();
	await expect(main).toHaveText("Static");
	await button("Run scripts").click();
	await expect(main).toHaveText("Temporary undefined null");
	writeFileSync(
		join(folder, "page.HTML"),
		"<main>Changed</main><script>document.querySelector('main').remove()</script>",
	);
	await expect(main).toHaveText("Changed");
	await expect(button("Run scripts")).toBeVisible();
	await button("image.png").click();
	await expect(w.locator(".file-image")).toHaveJSProperty("naturalWidth", 100);
	writeFileSync(
		join(folder, "image.png"),
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
	);
	await expect(w.locator(".file-view")).toContainText(
		"Cannot display this image",
	);
});
