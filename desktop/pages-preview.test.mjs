import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { busyConversation } from "./fixture-pages.mjs";

test("chat opens interactive local previews", async (t) => {
	const { d, win, daemon, end, field } = await busyConversation(t);
	const dir = join(d.profile, "nodes", "130");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "notes.html");
	writeFileSync(join(dir, "demo.js"), "window.demo=1");
	writeFileSync(join(d.profile, "outside.js"), "window.outside=1");
	symlinkSync(join(d.profile, "outside.js"), join(dir, "escape.js"));
	writeFileSync(
		file,
		'<script src="demo.js"></script><script src="escape.js"></script><input><button onclick="localStorage.ok=1">Try</button>',
	);
	copyFileSync("desktop/rig.png", join(dir, "shot.png"));
	const [thread] = daemon.threads.values();
	end({
		items: [
			...thread.turns[0].items,
			{
				type: "agentMessage",
				phase: "final_answer",
				text: "[Prototype](../../nodes/130/notes.html)\n\n![Shot](../../nodes/130/shot.png)",
			},
		],
	});
	await expect(win.getByRole("link", { name: "Prototype" })).toBeVisible();
	await expect(win.getByRole("img", { name: "Shot" })).toBeVisible();
	await field.fill("Keep my draft");
	await win.getByRole("link", { name: "Prototype" }).click();
	const frame = win.frameLocator("iframe");
	await frame.locator("input").fill("demo", { timeout: 3000 });
	await frame.getByText("Try").click();
	await win.getByRole("button", { name: "Preview actions" }).click();
	await expect(
		win.getByRole("button", { name: "Open in browser" }),
	).toBeVisible();
	await win.keyboard.press("Escape");
	expect(
		await frame
			.locator("body")
			.evaluate(() => [
				localStorage.ok,
				typeof window.pages,
				typeof require,
				window.demo,
				typeof window.outside,
			]),
	).toEqual(["1", "undefined", "undefined", 1, "undefined"]);
	const session = await win.context().newCDPSession(win);
	for (const button of ["back", "forward"]) {
		for (const type of ["mousePressed", "mouseReleased"])
			await session.send("Input.dispatchMouseEvent", {
				type,
				x: 600,
				y: 310,
				button,
				clickCount: 1,
			});
		if (button === "back") await expect(field).toHaveValue("Keep my draft");
	}
	await expect(win.locator("iframe")).toBeVisible();
	await expect(frame.locator("input")).toHaveValue("demo");
	await win.getByRole("button", { name: "Back", exact: true }).click();
	writeFileSync(file, "<h1>Second version</h1>");
	await win
		.getByRole("tab", { name: "notes.html · Updated" })
		.click({ timeout: 7000 });
	await expect(frame.locator("input")).toHaveValue("demo");
	await win.getByText("Updated · Reload").click({ timeout: 4000 });
	await expect(frame.getByText("Second version")).toBeVisible();
	await win.getByRole("button", { name: "Back", exact: true }).click();
	await win
		.getByRole("link", { name: "Prototype" })
		.click({ modifiers: ["Control"] });
	await expect(win.getByRole("tab", { name: "notes.html" })).toHaveCount(1);
	await expect(field).toHaveValue("Keep my draft");
	await win.getByRole("img", { name: "Shot" }).click();
	await expect(win.locator(".preview-pane:visible img")).toBeVisible();
});
