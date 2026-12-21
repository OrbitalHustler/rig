import { defineConfig } from "@playwright/test";
export default defineConfig({
	testDir: "tests",
	testMatch:
		process.env.RIG_LIVE_TEST === "1" ? "live.spec.ts" : "chat.spec.ts",
	outputDir: "artifacts/playwright",
	use: {
		launchOptions: { executablePath: process.env.RIG_CHROMIUM },
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
});
