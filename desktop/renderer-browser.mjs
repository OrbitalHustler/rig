import { chromium } from "@playwright/test";

export function launchBrowser(scrollbars = false) {
	return chromium.launch({
		ignoreDefaultArgs: scrollbars ? ["--hide-scrollbars"] : [],
		executablePath: process.env.RIG_CHROMIUM,
		env: { PATH: process.env.PATH },
	});
}

// Check the same executable and dependencies before joining the suite queue.
if (import.meta.main) {
	try {
		const browser = await launchBrowser();
		await browser.close();
	} catch (error) {
		console.error(error.message);
		console.error(
			"Install Playwright Chromium or set RIG_CHROMIUM to a working Chromium executable.",
		);
		process.exitCode = 1;
	}
}
