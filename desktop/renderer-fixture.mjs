import { chromium } from "@playwright/test";
import { build } from "vite";

export const emptyDashboard = {
	checked: 0,
	total: 0,
	checkedIds: [],
	rows: [],
	terminal: [],
	failed: [],
	putAwayUndo: [],
};

export async function openRenderer(t, viewport, fixture, data) {
	const { output } = await build({
		root: "desktop",
		configFile: "vite.config.ts",
		build: { write: false },
	});
	const browser = await chromium.launch({
		ignoreDefaultArgs: data?.large === 500 ? ["--hide-scrollbars"] : [],
		executablePath: process.env.RIG_CHROMIUM,
		env: { PATH: process.env.PATH },
	});
	t.after(() => browser.close());
	const page = await browser.newPage({
		viewport,
		timezoneId: "UTC",
		locale: "en-US",
	});
	const errors = [];
	page.on("pageerror", (err) => errors.push(err.message));
	await page.route("**/*", (route) => {
		const file = output.find(
			(file) =>
				file.fileName === new URL(route.request().url()).pathname.slice(1),
		);
		return file
			? route.fulfill({
					body: file.code ?? file.source,
					contentType: file.fileName.endsWith(".js")
						? "text/javascript"
						: file.fileName.endsWith(".css")
							? "text/css"
							: "text/html",
				})
			: route.abort();
	});
	await page.addInitScript(() => {
		window.diagnostics = {
			loaded() {},
			snapshot: async () => ({ incidents: [] }),
		};
	});
	await page.addInitScript(fixture, { ...data, dashboard: emptyDashboard });
	await page.goto("https://rig.test/index.html");
	page.setDefaultTimeout(4000);
	return { page, errors };
}
