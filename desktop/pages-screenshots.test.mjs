import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	assignmentTurn,
	desktop,
	fixtureDatabase,
	fixtures,
	sharedDaemon,
} from "./fixture-pages.mjs";
import screenshots from "./screenshots.cjs";

test("paste into node and chat, restore draft and hand image to Codex", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let first;
	daemon.add = (params, send) => {
		first = params;
		daemon.queue = [{ ...params, id: "first" }];
		send({ queuedSubmission: daemon.queue[0] });
	};
	let w = await d.launch();
	await d.create();
	await d.title().fill("Screenshot test");
	const paste = async (field) => {
		await d.evaluateHandle(({ clipboard, nativeImage, ClipboardItem }) =>
			clipboard.write([
				new ClipboardItem({
					"image/png": new Blob(
						[
							nativeImage
								.createFromPath(`${process.cwd()}/desktop/rig.png`)
								.toPNG(),
						],
						{ type: "image/png" },
					),
				}),
			]),
		);
		await field.press("Control+v");
		await expect(w.locator(".screenshots img").first()).toBeVisible();
	};
	const start = () => w.locator(".ready-chat textarea");
	await w.locator(".make-conversation").click();
	await start().fill("Fix this");
	await paste(start());
	await expect(start()).toHaveValue("Fix this");
	await d.shot("node");
	await d.close();
	w = await d.launch();
	await w.locator("#page-1").click();
	await expect(w.locator(".screenshots img").first()).toBeVisible();
	await start().press("Enter");
	await expect.poll(() => first?.input.length, { timeout: 14000 }).toBe(2);
	assert.equal(first.input[0].text, "Fix this\n[Screenshot]");
	assert.equal(first.input[1].type, "image");
	const dir = `${d.profile}/screenshots`;
	const path = `${dir}/${readdirSync(dir)[0]}`;
	assert.equal(
		first.input[1].url,
		`data:image/png;base64,${readFileSync(path).toString("base64")}`,
	);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	const chat = w.locator(".here .chat textarea[aria-label=Message]");
	await expect(chat).toBeEditable();
	await paste(chat);
	await w.getByRole("button", { name: "Copy screenshot 1" }).click();
	await expect(w.locator(".composer")).toContainText("Image copied");
	await d.resize(760, 720);
	await expect(w.locator(".here .write-send")).toBeInViewport({ ratio: 0.95 });
	await d.shot("chat");
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	// Cleanup sees saved drafts. Exercise both sides of the autosave boundary.
	const pinned = db.prepare(
		"SELECT count(*) AS n FROM draft WHERE instr(text, '[Screenshot ')",
	);
	await expect.poll(() => pinned.get().n).toBe(1);
	await w.getByRole("button", { name: "Remove screenshot 1" }).click();
	await expect(w.locator(".screenshots")).toHaveCount(0);
	await expect.poll(() => pinned.get().n).toBe(0);
	await screenshots(d.profile).clean(Date.now() + 8 * 86400000);
	assert.deepEqual(readdirSync(dir).length, 1);
	assert(existsSync(path));
	const thread = daemon.threads.get(first.threadId);
	const turn = assignmentTurn(first.clientUserMessageId, first.input[0].text);
	const sourceKey = `${first.clientUserMessageId}:0`;
	turn.items[0].content = [
		first.input[0],
		{
			type: "image",
			imageRef: { turnId: turn.id, itemId: "0", sourceKey, index: 1 },
		},
	];
	daemon.image = (params, send) => {
		assert.deepEqual(params, {
			threadId: thread.id,
			turnId: turn.id,
			itemId: "0",
			index: 1,
			sourceKey,
		});
		send({ url: first.input[1].url });
	};
	daemon.queue = [];
	thread.turns.push({ ...turn, status: "inProgress", completedAt: null });
	thread.status = { type: "active", activeFlags: [] };
	daemon.changed(thread);
	await expect
		.poll(() => db.prepare("SELECT evidence FROM attempt").get()?.evidence, {
			timeout: 14000,
		})
		.toBe("read");
	await screenshots(d.profile).clean();
	assert(!existsSync(path));
	await expect(w.locator('.here .chat img[alt="Image"]')).toBeVisible({
		timeout: 10000,
	});
	await d.close();
	w = await d.launch();
	await w.locator("#page-1").click();
	if (!(await w.locator(".here .chat").count()))
		await w.locator(".here .session-open").first().click();
	await expect(w.locator('.here .chat img[alt="Image"]')).toBeVisible({
		timeout: 10000,
	});
	await d.shot("restored");
	let steer;
	daemon.steer = (params, reply) => {
		steer = params;
		reply({});
	};
	const active = w.locator(".here .chat textarea[aria-label=Message]");
	await expect(active).toBeEditable();
	await paste(active);
	await paste(active);
	await expect(w.locator(".screenshots img")).toHaveCount(2);
	await w.getByRole("button", { name: "Remove screenshot 1" }).click();
	await expect(w.locator(".screenshots img")).toHaveCount(1);
	await active.press("Control+Enter");
	await expect.poll(() => steer?.input[1]?.type).toBe("image");
	assert.equal(steer.input[1].url, first.input[1].url);
	assert.equal(steer.expectedTurnId, turn.id);
	await d.close();
});
