import { after } from "node:test";
import { build } from "vite";
import { launchBrowser } from "./renderer-browser.mjs";

export const emptyDashboard = {
	checked: 0,
	total: 0,
	checkedIds: [],
	rows: [],
	terminal: [],
	failed: [],
	putAwayUndo: [],
};

// Only the immutable bundle and browser processes live for the test file.
// Each scenario gets its own context with fresh storage, routes and scripts.
let bundle;
const browsers = new Map();
after(async () => {
	for (const browser of browsers.values()) await browser.close();
});

export async function openRenderer(t, viewport, fixture, data) {
	bundle ??= build({
		root: "desktop",
		configFile: "vite.config.ts",
		build: { write: false },
	});
	const { output } = await bundle;
	const scrollbars = data?.large === 500;
	let browser = browsers.get(scrollbars);
	if (!browser?.isConnected()) {
		browser = await launchBrowser(scrollbars);
		browsers.set(scrollbars, browser);
	}
	const page = await browser.newPage({
		viewport,
		timezoneId: "UTC",
		locale: "en-US",
	});
	t.after(() => page.context().close());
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
