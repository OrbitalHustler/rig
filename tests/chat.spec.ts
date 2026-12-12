import { existsSync, writeFileSync } from "node:fs";
import { expect, file, read, send, test } from "./rig";

test("two disposable conversations, approval, denial and reset", async ({
	page,
	context,
	start,
}) => {
	const other = await context.newPage();
	const a = await start(page);
	const b = await start(other);
	expect(a.workspace).not.toBe(b.workspace);
	await expect(page.getByRole("option")).toHaveText(["Default", "Auto"]);
	await page.getByLabel("Mode").selectOption("auto");
	await expect(page.getByLabel("Mode")).toHaveValue("auto");
	await send(page, "private");
	await expect(page.locator(".assistant")).toHaveText("Auto: private");
	await send(page, "permission");
	await expect(page.getByText(/Awaiting your decision/)).toBeVisible();
	await page.reload();
	await expect(page.getByText(/Write note.txt · Pending/)).toBeVisible();
	await send(other, "permission");
	await other.getByRole("button", { name: "Deny" }).click();
	await expect(other.locator(".assistant")).toContainText("Denied.");
	await expect(other.locator("body")).not.toContainText("private");
	expect(existsSync(file(b, "note.txt"))).toBe(false);
	await page.getByRole("button", { name: "Allow once" }).click();
	await expect(page.locator(".assistant").last()).toContainText("Completed");
	expect(read(file(a, "note.txt"))).toBe("approved");
	expect(read(a.log)).not.toContain("private");
	const pid = read(file(a, "child"));
	await a.stop();
	expect(existsSync(`/proc/${pid}`)).toBe(false);
	await send(other, "still here");
	await expect(other.locator(".assistant").last()).toHaveText(
		"Echo: still here",
	);
	const fresh = await start(page);
	await expect(page.locator("article")).toHaveCount(0);
	expect(existsSync(file(fresh, "note.txt"))).toBe(false);
});
test("cancellation fences the next turn and ignores stale clicks", async ({
	page,
	start,
}) => {
	const rig = await start(page);
	await send(page, "hello");
	await expect(page.getByRole("status")).toHaveText("Complete");
	await send(page, "hold");
	await expect(page.getByText("First chunk")).toBeVisible();
	await page.evaluate(async () => {
		const ws = new WebSocket(`ws://${location.host}/ws`);
		await new Promise<void>((resolve) => {
			ws.onopen = () => {
				ws.send(JSON.stringify({ action: "cancel", turn: 1 }));
				ws.close();
				resolve();
			};
		});
	});
	await expect
		.poll(() => read(rig.log))
		.toContain("ignored stale or busy command");
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect.poll(() => existsSync(file(rig, "cancelled"))).toBe(true);
	await page.getByRole("textbox").fill("next");
	await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
	writeFileSync(file(rig, "release"), "");
	await expect(page.getByRole("status")).toHaveText("Cancelled");
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("status")).toHaveText("Complete");
	await expect(page.locator(".assistant")).toHaveText([
		"Echo: hello",
		"First chunk",
		"Echo: next",
	]);
	expect(read(rig.log)).toMatch(
		/Cancelling.*\n.*"ignored":true.*\n.*Cancelled.*\n.*Streaming/,
	);
});
test("cancel a pending decision", async ({ page, start }) => {
	const rig = await start(page);
	await send(page, "permission");
	await expect(page.getByText("Allow once")).toBeVisible();
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect(page.getByRole("status")).toHaveText("Cancelled");
	await expect(page.getByText("Allow once")).toHaveCount(0);
	await expect
		.poll(() => read(`${rig.data}/agent.jsonl`))
		.toContain('"event":"cancelled"');
});
test("adapter exit clears pending decision and reaps its child", async ({
	page,
	start,
}) => {
	const rig = await start(page);
	await send(page, "crash");
	await expect(page.getByText("Allow once")).toBeVisible();
	writeFileSync(file(rig, "exit"), "");
	await expect(page.getByRole("alert")).toContainText("Agent unavailable");
	await expect(page.getByText("Allow once")).toHaveCount(0);
	await expect
		.poll(() => existsSync(`/proc/${read(file(rig, "child"))}`))
		.toBe(false);
});
test("reject foreign origins, wrap long messages", async ({
	page,
	start,
	request,
}, info) => {
	const rig = await start(page);
	for (const origin of ["http://localhost", "null", `${rig.url}.invalid`]) {
		const result = await request.get(`${rig.url}/ws`, {
			headers: {
				Origin: origin,
				Upgrade: "websocket",
				Connection: "Upgrade",
				"Sec-WebSocket-Version": "13",
				"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
			},
		});
		expect(result.status()).toBe(403);
	}
	await page.screenshot({ path: info.outputPath("desktop.png") });
	await page.setViewportSize({ width: 340, height: 660 });
	await send(page, "a".repeat(300));
	await expect(page.getByRole("status")).toHaveText("Complete");
	expect(
		await page
			.locator("section")
			.evaluate((node) => node.scrollWidth <= node.clientWidth),
	).toBe(true);
	await expect
		.poll(() =>
			page
				.locator("section")
				.evaluate(
					(node) => node.scrollHeight - node.clientHeight - node.scrollTop,
				),
		)
		.toBeLessThan(2);
	await page.screenshot({ path: info.outputPath("mobile.png") });
});
test("adapter can acknowledge Auto while retaining Default", async ({
	page,
	start,
}) => {
	const rig = await start(page);
	writeFileSync(file(rig, "fallback"), "");
	await page.getByLabel("Mode").selectOption("auto");
	await expect
		.poll(() => read(rig.log).match(/"status":"Ready"/g)?.length)
		.toBe(2);
	await send(page, "fallback");
	await expect(page.locator(".assistant")).toHaveText("Echo: fallback");
	await expect(page.getByLabel("Mode")).toHaveValue("default");
});
