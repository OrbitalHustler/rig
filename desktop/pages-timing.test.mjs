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
	await seedChat(win, "codex");
	await win.locator(".session-open").waitFor();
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
	daemon.beforeItems = (p) => {
		// Folder indexing also runs at startup. Its complete-turn scan
		// reads 64 items ascending and never uses an item anchor.
		if (
			p.limit === 64 &&
			p.sortDirection === "asc" &&
			p.cursor?.type !== "item"
		)
			return;
		if (p.turnId && p.deferOutput) read.push(p);
	};
	const paint = async (selector, id) =>
		win.evaluate(
			async ({ selector, id }) => {
				const start = performance.now();
				document.querySelector(selector).click();
				while (!document.querySelector(`[data-moment="${id}"]`)) {
					if (performance.now() - start > 3000)
						throw Error("Transcript unavailable");
					await new Promise(requestAnimationFrame);
				}
				document.querySelector(".read-log").getBoundingClientRect();
				return Math.round(performance.now() - start);
			},
			{ selector, id },
		);
	const first = await paint(".session-open", 7999);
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
	const back = await paint(".session-open", 7976);
	assert.ok(Math.abs((await line().evaluate(y)) + 7) < 1);
	assert.equal(read.filter((p) => !p.cursor).length, 1);
	assert.equal(read[0].limit, 48);
	await d.close();
	read.length = 0;
	win = await d.launch();
	await win.getByRole("tab").first().waitFor();
	const restart = await paint('[role="tab"]', 7976);
	assert.ok(Math.abs((await line().evaluate(y)) + 7) < 1);
	assert.deepEqual(
		read
			.slice(0, 3)
			.map((p) => [p.sortDirection, p.limit, p.cursor?.itemId ?? p.itemIds]),
		[
			["desc", 24, "7976"],
			["asc", 24, "7976"],
			[undefined, undefined, ["7976"]],
		],
	);
	console.log("96k items, ms", { first, back, restart });
	await d.close();
});
