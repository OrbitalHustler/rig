import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	assignmentTurn,
	desktop,
	fixtures,
	seedChat,
	sharedDaemon,
} from "./fixture-pages.mjs";

test("Chat opens a 96,000 item history and restores a line on restart", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let win = await d.launch();
	await d.create();
	await d.title().fill("Transcript test");
	await seedChat(win, "codex");
	const chat = () =>
		win
			.getByRole("group", { name: "Codex #1", exact: true })
			.getByRole("button", { name: /^Codex #1/ });
	await chat().waitFor();
	const [thread] = daemon.threads.values();
	// Metadata reads omit items. Only thread/items/list or read can return them.
	thread.turns = Array.from({ length: 12 }, (_, turn) => {
		const header = assignmentTurn(crypto.randomUUID(), "");
		const items = Array.from({ length: 8000 }, (_, i) => ({
			type: "agentMessage",
			text: `Marker ${turn} / ${i} along the path.`,
		}));
		return Object.defineProperty(header, "items", {
			value: items,
			enumerable: false,
		});
	});
	const read = [];
	daemon.beforeItems = (request) => {
		if (request.threadId === thread.id && request.turnId && request.deferOutput)
			read.push(request);
	};
	const paint = (button, id) =>
		button.evaluate(async (element, id) => {
			const start = performance.now();
			element.click();
			while (!document.querySelector(`[data-moment="${id}"]`)) {
				if (performance.now() - start > 3000)
					throw Error("Transcript unavailable");
				await new Promise(requestAnimationFrame);
			}
			document.querySelector(".read-log").getBoundingClientRect();
			return Math.round(performance.now() - start);
		}, id);
	const first = await paint(chat(), 7999);
	const line = () => win.locator('[data-moment="7976"]');
	const y = (el) =>
		el.getBoundingClientRect().top -
		el.closest(".read-log").getBoundingClientRect().top;
	await line().evaluate((el) => {
		el.scrollIntoView();
		const log = el.closest(".read-log");
		log.scrollTop += 7;
		// Notify the reader in the same task as this scripted move. Otherwise
		// a render can follow the tail before Chromium dispatches scroll.
		log.dispatchEvent(new Event("scroll"));
	});
	await expect.poll(() => line().evaluate(y)).toBeCloseTo(-7, 0);
	await win
		.getByRole("button", { name: "Close conversation", exact: true })
		.click();
	const back = await paint(chat(), 7976);
	assert.ok(Math.abs((await line().evaluate(y)) + 7) < 1);
	await d.close();
	read.length = 0;
	win = await d.launch();
	const tab = win.getByRole("tab", { name: "Transcript test", exact: true });
	await tab.waitFor();
	const restart = await paint(tab, 7976);
	await expect(line()).toHaveText(/^Marker \d+ \/ 7976 along the path\.$/);
	assert.ok(Math.abs((await line().evaluate(y)) + 7) < 1);
	assert.ok(
		read.some((request) => request.cursor?.itemId === "7976"),
		"Transcript restoration must request the saved anchor in the selected chat",
	);
	console.log("96k items, ms", { first, back, restart });
	await d.close();
});
