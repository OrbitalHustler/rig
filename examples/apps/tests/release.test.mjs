import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture.mjs";

test("a runtime missing dependencies cannot produce an installable bundle", (t) => {
	const root = mkdtempSync("/tmp/rig-build-");
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const apps = join(import.meta.dirname, "..");
	const output = join(root, "bundle");
	execFileSync("python3", ["-m", "venv", "--without-pip", root]);
	const result = spawnSync(
		join(root, "bin/python"),
		[join(apps, "build.py"), join(apps, "counter"), output],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Sync the runtime from .*requirements.txt/);
	assert.equal(existsSync(output), false);
});

test("the static example loads with no backend and requires a view credential", async (t) => {
	const { page, gateway } = await fixture(t, "static");
	const guest = await page("checklist");
	await expect(
		guest.getByRole("heading", { name: "Release checklist" }),
	).toBeVisible();
	await expect(guest.getByRole("listitem")).toHaveCount(4);
	const g = await gateway("second");
	assert.equal((await fetch(g.origin)).status, 403);
	for (const width of [800, 320]) {
		await guest.setViewportSize({ width, height: 450 });
		assert.ok(
			await guest.evaluate(
				() => document.documentElement.scrollWidth <= innerWidth,
			),
		);
		if (process.env.SCREENSHOTS)
			await guest.screenshot({
				path: join(process.env.SCREENSHOTS, `checklist-${width}.png`),
			});
	}
});
