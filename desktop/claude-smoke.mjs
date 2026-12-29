import { resolve } from "node:path";
import { _electron, expect } from "@playwright/test";

const app = await _electron.launch({
	executablePath: resolve("node_modules/electron/dist/electron"),
	args: ["--ozone-platform=headless", "--disable-gpu", "desktop/main.cjs"],
	env: {
		HOME: process.argv[2],
		PATH: process.env.PATH,
		RIG_PROFILE_DIR: `${process.argv[2]}/rig`,
	},
	chromiumSandbox: true,
	timeout: 10000,
});
const win = await app.firstWindow();
win.setDefaultTimeout(8000);
await app.evaluate(({ BrowserWindow }) =>
	BrowserWindow.getAllWindows()[0].setSize(1100, 800),
);
win.on("pageerror", (e) => console.error(e));
try {
	await win.getByRole("button", { name: "New node" }).first().click();
	await win.getByLabel("Model", { exact: true }).selectOption("claude/sonnet");
	await win.getByLabel("Reasoning effort").selectOption("medium");
	const field = win.locator(".node-start textarea");
	await field.fill("FIRST-QUESTION");

	await field.press("Enter");
	await win
		.getByRole("button", { name: "Allow", exact: true })
		.click({ timeout: 10000 });
	await expect(win.locator(".chat")).toContainText("SECOND", {
		timeout: 11000,
	});
	await expect(win.locator(".chat")).toContainText("FIRST-QUESTION");
	await expect(win.locator(".chat .model-options select").first()).toBeEnabled({
		timeout: 7000,
	});
	await win
		.locator(".chat select[aria-label=Model]")
		.selectOption("claude/opus");
	await expect(win.locator(".chat select[aria-label=Model]")).toHaveValue(
		"claude/opus",
	);
	const reply = win.getByLabel("Message", { exact: true });
	await reply.fill("WAKE-RIG");
	await reply.press("Enter");
	await expect(win.locator(".chat")).toContainText("THIRD", { timeout: 10000 });
	await expect(win.locator(".chat")).not.toContainText("Sending…");
	await expect(win.locator(".chat")).not.toContainText(
		"This may not have arrived",
	);
	await reply.fill("STOP-TEST");
	await reply.press("Enter");
	await win.getByRole("button", { name: "Stop", exact: true }).click();
	await win.getByRole("button", { name: "Resume", exact: true }).click();
	await expect(win.locator(".chat")).toContainText("RESUMED", {
		timeout: 10000,
	});
} finally {
	await app.close();
}
