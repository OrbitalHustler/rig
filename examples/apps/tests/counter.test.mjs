import assert from "node:assert/strict";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture.mjs";

const button = (page, name) => page.getByRole("button", { name });
const count = (page) => page.locator("output");

test("contested revision, lifetime lock, EOF shutdown and durable receipt identity", async (t) => {
	const { root, child, start, launch, gateway } = await fixture(
		t,
		"counter",
		"manual",
	);
	const contender = launch(join(root, "second"));
	assert.notEqual((await once(contender, "exit"))[0], 0);
	async function submit(view, key, revision, delta) {
		const g = await gateway(view);
		const headers = {
			"X-Rig-View": g.secret,
			"content-type": "application/json",
			"Idempotency-Key": key,
		};
		if (revision !== null) headers["If-Match"] = `"${revision}"`;
		return fetch(`${g.origin}/api/command`, {
			method: "POST",
			headers,
			body: JSON.stringify({ delta }),
		});
	}
	const keys = [crypto.randomUUID(), crypto.randomUUID()];
	assert.equal((await submit("missing", keys[0], null, 1)).status, 428);
	const results = await Promise.all(
		keys.map((key, i) => submit(`race${i}`, key, 0, i ? -1 : 1)),
	);
	assert.deepEqual(results.map((r) => r.status).sort(), [200, 412]);
	const winner = results.findIndex((r) => r.ok);
	const delta = winner ? -1 : 1;
	assert.equal(results[winner].headers.get("etag"), '"1"');
	assert.deepEqual(await results[winner].json(), { revision: 1, count: delta });
	const exited = once(child, "exit");
	child.stdin.end();
	assert.equal((await exited)[0], 0);
	await start();
	assert.equal(
		(await submit("different", keys[winner], 0, -delta)).status,
		409,
	);
	assert.equal(
		(await submit("changedBase", keys[winner], 1, delta)).status,
		409,
	);
	assert.equal((await submit("later", crypto.randomUUID(), 1, 1)).status, 200);
	assert.deepEqual(
		await (await submit("retry", keys[winner], 0, delta)).json(),
		{ revision: 1, count: delta },
	);
});

test("dropped success, later edit and retry across guest reload", async (t) => {
	const { page } = await fixture(t, "counter");
	const a = await page("left"),
		b = await page("right");
	await expect(count(b)).toHaveText("0");
	await a.route(
		"**/api/command",
		async (route) => {
			const response = await route.fetch();
			assert.equal(response.status(), 200);
			await route.abort();
		},
		{ times: 1 },
	);
	await button(a, "Increment").click();
	await expect(a.getByRole("alert")).toContainText("Unconfirmed");
	await expect(button(a, "Decrement")).toBeDisabled();
	await expect(count(b)).toHaveText("1");
	await button(b, "Increment").click();
	await expect(count(b)).toHaveText("2");
	await a.reload();
	await expect(count(a)).toHaveText("2");
	await expect(button(a, "Increment")).toBeDisabled();
	await button(a, "Retry").click();
	await expect(button(a, "Increment")).toBeEnabled();
	await expect(count(a)).toHaveText("2");
	await expect(a.locator("footer")).toContainText("Saved at revision 1");
	await a.reload();
	await expect(button(a, "Increment")).toBeEnabled();
	await button(a, "Decrement").click();
	await expect(count(b)).toHaveText("1");
	if (process.env.SCREENSHOTS)
		await b.screenshot({ path: join(process.env.SCREENSHOTS, "counter.png") });
});

test("denied commit keeps intent and leaves both state and receipt untouched", async (t) => {
	const { page } = await fixture(t, "counter", "deny");
	const a = await page("left");
	await a.setViewportSize({ width: 320, height: 240 });
	const failure = a.waitForResponse("**/api/command");
	await button(a, "Increment").click();
	assert.equal((await failure).status(), 503);
	await expect(a.getByRole("alert")).toContainText("Add one");
	if (process.env.SCREENSHOTS)
		await a.screenshot({ path: join(process.env.SCREENSHOTS, "failed.png") });
	await expect(button(a, "Retry")).toBeInViewport({ ratio: 1, timeout: 500 });
	await expect(count(a)).toHaveText("0");
	await a.reload();
	await button(a, "Retry").click();
	await expect(count(a)).toHaveText("1");
	await expect(button(a, "Increment")).toBeEnabled();
});

test("kill during commit, another view makes identical edit, retry conflicts", async (t) => {
	const { page, child, start } = await fixture(t, "counter", "kill");
	const a = await page("left");
	const exited = once(child, "exit");
	await button(a, "Increment").click();
	assert.equal((await exited)[1], "SIGKILL");
	await expect(button(a, "Reconnect")).toBeVisible();
	await start();
	const b = await page("right");
	await expect(count(b)).toHaveText("0");
	await button(b, "Increment").click();
	await expect(count(b)).toHaveText("1");
	await button(a, "Reconnect").click();
	await expect(count(a)).toHaveText("1");
	await button(a, "Retry").click();
	await expect(a.getByRole("alert")).toContainText("Conflict");
	await button(a, "Discard").click();
	await expect(button(a, "Increment")).toBeEnabled();
	await expect(count(a)).toHaveText("1");
});

test("a stalled event connection offers reconnect before admitting edits", async (t) => {
	const { page } = await fixture(t, "counter");
	const a = await page("left");
	await expect(button(a, "Increment")).toBeEnabled();
	await a.clock.install();
	const stalled = Promise.withResolvers();
	await a.route(
		"**/api/events",
		async () => {
			stalled.resolve();
			await new Promise((resolve) => a.once("close", resolve));
		},
		{ times: 1 },
	);
	await a.reload();
	await stalled.promise;
	await a.clock.fastForward(11000);
	await expect(button(a, "Reconnect")).toBeVisible({ timeout: 1000 });
	await expect(button(a, "Increment")).toBeDisabled();
	await button(a, "Reconnect").click();
	await expect(button(a, "Increment")).toBeEnabled();
});
