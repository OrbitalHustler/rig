import assert from "node:assert/strict";
import test from "node:test";
import { build } from "vite";
import { launchBrowser } from "./renderer-browser.mjs";

test("Background terminals use provider inventory and exact item identities", async (t) => {
	const [{ output }] = await build({
		configFile: false,
		define: { "process.env.NODE_ENV": JSON.stringify("production") },
		logLevel: "silent",
		build: {
			write: false,
			lib: {
				entry: "desktop/Background.tsx",
				formats: ["iife"],
				name: "Background",
			},
		},
		plugins: [
			{
				name: "background-test",
				enforce: "pre",
				transform(code, id) {
					if (id.endsWith("/desktop/Background.tsx"))
						return (
							code +
							`
 import {createRoot} from "react-dom/client";
 createRoot(document.body).render(<div className="background-test"><Background id="chat" available provider="codex" jump={(...args)=>window.jump=args}/><Background id="other" available provider="claude" jump={()=>{}}/></div>);
 `
						);
				},
			},
		],
	});
	const browser = await launchBrowser();
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 600, height: 650 } });
	page.setDefaultTimeout(3000);
	await page.setContent(
		"<style>body{background:#17181b}.background-test{margin-top:470px;display:grid}</style>",
	);
	await page.evaluate(() => {
		window.requests = [];
		window.pages = {
			async talk(id, q) {
				window.requests.push([id, q]);
				if (q.kind === "background")
					return window.unavailable
						? null
						: {
								thread: "thread",
								rows: window.stopped
									? []
									: [{ item: "item", process: "proc", command: "cargo test" }],
							};
				if (q.kind === "backgroundOutput")
					return { turn: "turn", output: "test passed" };
				if (q.kind === "stopBackground") {
					window.stopped = !!window.confirmStop;
					return window.stopped;
				}
			},
		};
	});
	await page.addStyleTag({
		content: output.find((f) => f.fileName.endsWith(".css")).source,
	});
	await page.addScriptTag({
		content: output.find((f) => f.type === "chunk").code,
	});
	const button = (name) => page.getByRole("button", { name });
	await button("1 background process").click();
	await button("cargo test").click();
	await page.getByText("test passed").waitFor();
	const box = await page.locator(".background-panel:visible").boundingBox();
	assert.ok(
		box.x >= 0 && box.y > 0 && box.y + box.height < 470,
		JSON.stringify(box),
	);
	await button("Show in chat").click();
	assert.deepEqual(await page.evaluate(() => window.jump), ["turn", "item"]);
	await button("1 background process").click();
	await button("cargo test").click();
	await button("Stop process").click();
	await page.getByRole("alert").waitFor();
	assert.deepEqual(
		await page.evaluate(() =>
			window.requests.find(([, q]) => q.kind === "stopBackground"),
		),
		[
			"chat",
			{
				kind: "stopBackground",
				thread: "thread",
				item: "item",
				process: "proc",
			},
		],
	);
	await page.evaluate(() => (window.confirmStop = true));
	await button("Stop process").click();
	await button("0 background processes").waitFor();
	await page.keyboard.press("Escape");
	await button("Processes unavailable").click();
	await page.getByText(/Claude does not report/).waitFor();
	assert.ok(
		await page.evaluate(() => window.requests.every(([id]) => id === "chat")),
	);
	await button("Close").click();
	await page.evaluate(() => (window.unavailable = true));
	await button("0 background processes").click();
	await page.getByText("Process status unavailable.").waitFor();
});
