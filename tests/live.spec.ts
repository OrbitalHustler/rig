import { expect, send, test } from "./rig";

test("Claude responds in a disposable workspace", async ({ page, start }) => {
	test.setTimeout(150000);
	await start(page, true);
	await send(page, "Reply with just RIG_OK. Do not use tools.");
	await expect(page.getByRole("status")).toHaveText("Complete", {
		timeout: 75000,
	});
	await expect(page.locator(".assistant")).toContainText("RIG_OK");
});
