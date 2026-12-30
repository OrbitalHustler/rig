import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { build, preview } from "vite";

const proof = resolve(process.argv[2] ?? "artifacts/dashboard");
const outDir = await mkdtemp(join(tmpdir(), "rig-dashboard-"));
const config = {
	root: "desktop",
	configFile: resolve("vite.config.ts"),
	logLevel: "warn",
	build: {
		outDir,
		emptyOutDir: true,
		rolldownOptions: { input: resolve("desktop/dashboard/index.html") },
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
	const page = await browser.newPage({ timezoneId: "America/New_York" });
	// The offline example must also work on a spring-forward day.
	await page.clock.setFixedTime(new Date("2027-03-14T17:47:00Z"));
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	page.on("console", (m) => {
		if (["error", "warning"].includes(m.type())) errors.push(m.text());
	});
	const root = server.resolvedUrls.local[0];
	const list = page.locator(".db-list");
	const row = (id) => page.locator(`[data-id="${id}"]`);
	const picture = (name) =>
		page.screenshot({ path: join(proof, `${name}.png`) });
	async function scene(name = "", width = 1440) {
		await page.setViewportSize({ width, height: 1000 });
		await page.goto(`${root}dashboard/?scene=${name}`);
		await page.locator(".db").waitFor();
		await page.evaluate(() => document.fonts.ready);
		const clipped = await page
			.locator(".db,.db-list,.db-row,.db-index,.db-group")
			.evaluateAll((nodes) =>
				nodes
					.filter((n) => n.scrollWidth > n.clientWidth + 1)
					.map((n) => [n.id, n.className, n.scrollWidth, n.clientWidth]),
			);
		assert.deepEqual(clipped, []);
	}
	await scene("restart");
	const all = page.getByRole("button", { name: "Resume all" });
	await expect(page.locator(".db-recovery")).toContainText(
		"3 conversations cut off",
	);
	await picture("restart");
	await page
		.locator(".db-group")
		.filter({ has: row(1) })
		.getByRole("button", { name: "Resume (2)" })
		.click();
	await expect(row(1)).toHaveAttribute("data-reason", "Working");
	await expect(row(2).locator(".db-resume")).toHaveCount(0);
	await row(3).locator(".db-resume").click();
	await expect(row(3)).toHaveAttribute("data-reason", "Working");
	await expect(page.locator(".db-resume")).toHaveCount(0);
	await scene("restart", 760);
	await all.click();
	await expect(page.locator('.db-row[data-reason="Working"]')).toHaveCount(2);
	await expect(row(4)).toHaveAttribute("data-reason", "Stopped by you");
	await expect(row(5)).toHaveAttribute("data-reason", "Cut off");
	await scene("stale");
	await all.click();
	await expect(page.getByRole("alert")).toContainText("Conversation changed.");
	await expect(all).toHaveCount(0);
	await scene("partial-resume", 380);
	await expect(page.locator(".db-recovery")).toContainText(
		"in Rig development",
	);
	await all.click();
	await expect(page.getByRole("alert")).toContainText("Review #2");
	await expect(row(3)).toHaveAttribute("data-reason", "Working");
	await expect(page.locator(".db-recovery")).toContainText(
		"1 conversation cut off",
	);
	await scene("rules");
	await expect(page.locator(".db-index h2")).toHaveText("For you 5");
	await expect(row(2)).toHaveCount(0);
	await page.locator(".db-more").first().click();
	await expect(row(2)).toHaveAttribute("data-section", "Member");
	await expect(row(2).locator(".db-action")).toHaveCount(0);
	await expect(row(3)).toContainText("Asks permission");
	await expect(row(3)).toContainText("Needs an answer");
	await picture("rules");
	await expect(row(6)).toContainText("Needs an answer");
	await row(6).getByRole("button", { name: "Undo Index" }).click();
	await expect(row(6)).toContainText("Finished");
	await expect(row(6)).toContainText("Needs an answer");
	await row(6).getByRole("button", { name: "Done Index" }).click();
	await expect(row(6)).not.toContainText("Finished");
	await expect(row(6)).toContainText("Needs an answer");
	await row(4).getByRole("button", { name: /Done/ }).click();
	await row(4).getByRole("button", { name: /Undo/ }).click();
	await expect(row(4)).toHaveAttribute("data-section", "Your turn");
	for (const width of [1440, 760]) {
		await scene("rules", width);
		if (width === 760) await page.locator(".db-toggle").click();
		await page
			.locator(".db-shortcuts button")
			.filter({ hasText: "Deleted conversation 7" })
			.press("Enter");
		await expect(row(7).locator(".db-name span")).toBeFocused();
		await expect(row(7)).toBeInViewport();
		await expect(row(7).getByRole("link")).toHaveCount(0);
	}
	await scene("pilot");
	await expect(row("pilot").locator(".db-words")).toHaveText(
		"Goal: Finish the live page corrections.",
	);
	await scene();
	await picture("mix");
	await expect(page.locator(".db-index h2")).toHaveText("For you 12");
	await expect(
		page.locator(".db-list section").first().locator(".db-group h3"),
	).toHaveCount(4);
	const ids = await page
		.locator(".db-list section")
		.first()
		.locator(".db-team>.db-row:first-child")
		.evaluateAll((els) => els.map((e) => e.dataset.id));
	assert.deepEqual(ids, [
		"tokens",
		"quick",
		"advisor",
		"docs",
		"pilot",
		"quotes",
		"payments",
		"away",
		"appliances",
		"tax",
	]);
	await expect(row("payments")).toHaveCount(1);
	await expect(row("pilot").locator(".db-goal")).toHaveCount(0);
	await expect(row("drift").locator(".db-goal")).toHaveText("Goal paused");
	await expect(row("tokens").locator(".db-words")).toHaveText(
		"Local time or UTC?",
	);
	await expect(row("tokens")).toHaveAttribute("data-reason", "Finished");
	await expect(row("pilot").locator(".db-words")).toHaveCount(0);
	await expect(row("pilot").locator(".db-context")).toHaveText(
		"Migration tests needs you",
	);
	await expect(row("runner").locator(".db-words")).toHaveText(
		"Live page sequence asked: Run the migration tests.",
	);
	await expect(row("docs").locator(".db-badge i")).toHaveCSS(
		"background-color",
		"rgba(0, 0, 0, 0)",
	);
	await expect(row("docs")).toContainText("2 questions");
	const guide = page
		.locator(".db-shortcuts button")
		.filter({ hasText: "Guide pilot" });
	await expect(guide).toContainText("2 questions");
	await expect(guide).toHaveAttribute("data-tip", /2 questions/);
	await expect(guide.locator(".db-badge i")).toHaveCSS(
		"background-color",
		"rgba(0, 0, 0, 0)",
	);
	await expect(row("docs").locator(".db-words")).toHaveText(
		"You asked: Prepare the chapters of the user guide.",
	);
	await expect(
		page.locator('.db-row[data-reason="Needs an answer"]'),
	).toHaveCount(1);
	await expect(row("monitor").locator(".db-words")).toHaveCount(0);
	await expect(row("pilot").locator(".db-badge")).toHaveAccessibleName(/Codex/);
	await expect(row("advisor").locator(".db-badge")).toHaveAccessibleName(
		/Codex/,
	);
	await expect(row("quick").locator(".db-name")).toHaveCSS(
		"align-items",
		"baseline",
	);
	const before = await row("advisor").boundingBox();
	await page.evaluate(() => {
		location.hash = "update";
	});
	await expect(row("quick").locator(".db-words")).toHaveText(
		"The resize fix is ready. All tests passed.",
	);
	assert.deepEqual(await row("advisor").boundingBox(), before);
	await row("quick").locator("time").hover();
	await expect(page.getByRole("tooltip")).toBeVisible();
	await expect(page.getByRole("tooltip")).toContainText("13:22");
	await picture("tip");
	await page.keyboard.press("Escape");
	await page
		.locator(".db-shortcuts button")
		.filter({ hasText: "Migration tests" })
		.focus();
	await page.keyboard.press("Enter");
	const deep = row("runner").locator("a").first();
	await expect(deep).toBeFocused();
	await expect(deep).toBeInViewport();
	await page.keyboard.press("Enter");
	await expect(page.getByRole("dialog")).toContainText("Migration tests");
	await page.keyboard.press("Escape");
	await expect(deep).toBeFocused();
	await row("editor").locator("..").locator(".db-more").click();
	await expect(row("ime").locator(".db-paths")).toContainText("Japanese input");
	await row("docs").locator("..").locator(".db-more").click();
	await expect(row("ch5")).toBeVisible();
	await list.evaluate((el) => {
		el.scrollTop = 1050;
	});
	await picture("scrolled");
	const active = page.locator('section[aria-label="Your turn"]');
	await expect(active.locator("h2")).toBeInViewport();
	await active.locator("h2 button").click();
	assert.equal(await list.evaluate((el) => el.scrollTop), 0);
	await page.locator(".db-project a").first().click();
	await expect(page.getByRole("dialog")).toContainText("Rig development");
	await page.keyboard.press("Escape");
	await row("quick")
		.getByRole("button", { name: "Done Quick open resize fix" })
		.click();
	await expect(row("quick")).toHaveAttribute("data-section", "Done recently");
	await expect(page.locator(".db-index h2")).toHaveText("For you 11");
	await row("quick").locator(".db-action").focus();
	await page.keyboard.press("Enter");
	await expect(row("quick")).toHaveAttribute("data-section", "Your turn");
	await expect(row("quick").locator(".db-words")).toHaveText(
		"The resize fix is ready. All tests passed.",
	);
	await expect(page.locator(".db-index h2")).toHaveText("For you 12");
	for (let cycle = 0; cycle < 2; cycle++) {
		await row("trip")
			.getByRole("button", { name: "Undo Trip planning" })
			.click();
		await expect(row("trip").locator("time")).toHaveText("2 h 42");
		await expect(active.locator(".db-row").first()).toHaveAttribute(
			"data-id",
			"trip",
		);
		await row("trip")
			.getByRole("button", { name: "Done Trip planning" })
			.click();
	}
	await scene("delegated");
	await expect(page.locator(".db-index")).toHaveCount(0);
	await expect(row("child").locator(".db-action")).toHaveCount(0);
	await scene("one");
	await picture("one");
	await row("quick").locator(".db-action").click();
	await expect(page.getByText("Undo", { exact: true })).toBeVisible();
	await scene("empty");
	await expect(page.getByText("No conversations yet")).toBeVisible();
	await picture("empty");
	await scene("offline");
	await expect(page.getByRole("status")).toHaveText("Not watching since 02:10");
	await expect(page.locator(".db-action")).toHaveCount(0);
	await picture("offline");
	await scene("many");
	await expect(page.locator(".db-team")).toHaveCount(20);
	await page.locator(".db-more").first().click();
	await expect(page.locator(".db-team").first().locator(".db-row")).toHaveCount(
		10,
	);
	await page
		.locator(".db-shortcuts button")
		.filter({ hasText: "Conversation 196" })
		.click();
	await expect(row(195)).toBeInViewport();
	await expect(row(180).locator(".db-paths")).toHaveText("Savings");
	await expect(row(184).locator(".db-paths a")).toHaveCount(0);
	const member = row(184).locator(".db-name a");
	await expect(member).toHaveCSS("white-space", "nowrap");
	await expect(member).toHaveCSS("text-overflow", "ellipsis");
	await expect(member).toHaveAttribute("data-tip", /Conversation 185/);
	await picture("many");
	await scene("long");
	await picture("long");
	await scene("long", 380);
	await picture("long-narrow");
	await scene("", 760);
	await picture("mix-narrow");
	await page.locator(".db-toggle").click();
	await page
		.locator(".db-shortcuts button")
		.filter({ hasText: "Delivery dates" })
		.click();
	await expect(row("dates")).toBeInViewport();
	await expect(page.locator(".db-toggle")).toHaveAttribute(
		"aria-expanded",
		"false",
	);
	for (const pointer of [true, false]) {
		await scene("one");
		const button = row("quick").locator(".db-action");
		if (pointer) {
			await button.hover();
			await page.mouse.down();
		} else {
			await button.focus();
			await page.keyboard.down("Space");
		}
		await page.evaluate(() => {
			location.hash = "update";
		});
		await expect(row("quick")).toContainText("The resize fix is ready.");
		if (pointer) await page.mouse.up();
		else await page.keyboard.up("Space");
		await expect(button).toHaveText("Done");
		await button.click();
		await expect(button).toHaveText("Undo");
	}
	await scene("opening");
	await expect(page.getByText("Checking conversations…")).toBeVisible();
	for (const width of [1440, 760, 380]) {
		await scene("checking", width);
		await expect(page.getByRole("status")).toContainText("Checking 34 of 92");
		await expect(
			page.getByRole("region", { name: "Not checked" }),
		).toContainText("Tile samples");
		await expect(row(12)).toContainText("Catching up");
		await expect(row(12).locator("button")).toHaveCount(0);
		await picture(`checking-${width}`);
		await scene("see", width);
		await picture(`see-${width}`);
		const terminal = page.getByRole("region", { name: "Saved Claude chats" });
		await expect(terminal.locator(".db-action,i")).toHaveCount(0);
		const link = terminal.getByRole("link", { name: "Open Walking routes" });
		await link.scrollIntoViewIfNeeded();
		await picture(`terminal-${width}`);
		await link.hover();
		await expect(page.getByRole("tooltip")).toHaveText(
			"Read saved history in Rig",
		);
		await link.click();
		await expect(page.getByRole("dialog")).toContainText(
			"Read saved history in Rig",
		);
		await page.keyboard.press("Escape");
		await expect(link).toBeFocused();
	}
	await scene("failed");
	await expect(page.getByRole("status")).toContainText("1 not checked");
	await expect(page.getByText("Nothing needs you")).toHaveCount(0);
	await scene("terminal");
	await expect(page.getByText("Nothing needs you")).toHaveCount(0);
	await scene("settled");
	await expect(page.getByText("Nothing needs you")).toBeVisible();
	await scene("disconnected");
	await expect(page.getByRole("status")).toContainText("Reconnecting");
	await expect(page.locator(".db-action")).toHaveCount(0);
	await scene("write-error");
	await row("quick").locator(".db-action").click();
	await expect(page.getByRole("alert")).toContainText("Could not save Done");
	await expect(row("quick").locator(".db-action")).toHaveText("Done");
	await scene("lost-reply");
	await row("quick").locator(".db-action").click();
	await expect(page.getByRole("alert")).toContainText("Could not confirm Done");
	await expect(row("quick").locator(".db-action")).toHaveText("Undo");
	await scene("stale");
	await expect(row(17)).toContainText("Cut off");
	await row(17).locator(".db-action").click();
	await expect(page.getByRole("alert")).toContainText("Done was not applied");
	await expect(row(17)).toContainText("The shelves fit.");
	await picture("stale");
	await row(17).locator(".db-action").click();
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expect(row(17)).toHaveAttribute("data-section", "Done recently");
	await scene("many");
	const destination = row(195).locator(".db-name a");
	await destination.focus();
	const scroll = () => list.evaluate((el) => el.scrollTop);
	const top = await scroll();
	assert(top > 0);
	await destination.press("Enter");
	await page.keyboard.press("Escape");
	await expect(destination).toBeFocused();
	assert.equal(await scroll(), top);
	assert.deepEqual(errors, []);
	console.log(`Dashboard checks passed. Screenshots in ${proof}`);
} finally {
	await browser.close();
	await server.close();
	await rm(outDir, { recursive: true, force: true });
}
