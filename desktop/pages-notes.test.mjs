import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { busyConversation, seedChat } from "./fixture-pages.mjs";

test("Conversation notes stay separate from messages", async (t) => {
	const { d, win, field, end } = await busyConversation(t);
	const button = (name) => win.getByRole("button", { name, exact: true });
	const note = win.getByRole("textbox", { name: "Conversation notes" });
	await field.fill("Existing");
	await expect(win.locator(".composer textarea")).toHaveCount(1);
	await button("Notes").click();
	await expect(note).toBeFocused();
	await note.fill("Question");
	await note.press("End");
	await note.press("Enter");
	await note.pressSequentially("Later");
	await expect(field).toHaveValue("Existing");
	const box = await win.locator(".conversation-notes").boundingBox();
	const shell = await win.locator(".input-shell").boundingBox();
	assert.ok(
		Math.abs(box.x - shell.x) < 1 &&
			Math.abs(box.width - shell.width) < 1 &&
			Math.abs(box.y + box.height + 8 - shell.y) < 1,
	);
	await note.press("Escape");
	await expect(note).toBeHidden();
	end();
	await expect(button("Send")).toBeVisible();
	await d.create();
	await seedChat(win);
	await win.locator(".session-open").click();
	await button("Notes").click();
	await expect(note).toHaveValue("");
	await note.fill("Separate");
	await note.press("Escape");
	await win.locator("#page-1").click();
	await button("Notes").click();
	await expect(note).toHaveValue("Question\nLater");
	await note.press("Control+Home");
	await note.press("Shift+End");
	await button("Add to draft").click();
	await expect(field).toHaveValue("Existing\n\nQuestion");
	await button("Notes").click();
	await expect(note).toHaveValue("Question\nLater");
	await note.fill("");
	await button("Close notes").click();
	await expect(button("Notes")).toHaveAttribute("data-filled", "false");
	await d.close();
	const again = await d.launch();
	await again.locator("#page-2").click();
	await again.getByRole("button", { name: "Notes", exact: true }).click();
	await expect(
		again.getByRole("textbox", { name: "Conversation notes" }),
	).toHaveValue("Separate");
	await d.close();
});

test("Drag the top of notes to grow the writing area above the message", async (t) => {
	const { d, win } = await busyConversation(t);
	await win.getByRole("button", { name: "Notes", exact: true }).click();
	const note = win.getByRole("textbox", { name: "Conversation notes" });
	await note.fill("Keep this");
	const box = () => win.locator(".conversation-notes").boundingBox();

	const before = await box(),
		input = await note.boundingBox();
	const x = before.x + before.width / 2;
	await win.mouse.move(x, before.y + 6);
	await win.mouse.down();
	await win.mouse.move(x, before.y + 6 - 200, { steps: 8 });
	await win.mouse.up();
	const after = await box();
	assert.ok(
		after.height > before.height + 195,
		JSON.stringify({ before, after }),
	);
	assert.ok((await note.boundingBox()).height > input.height + 195);
	assert.ok(Math.abs(after.y + after.height - before.y - before.height) < 1);
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	await win.mouse.move(0, 0);
	await click("Expand notes");
	const full = await box();
	assert.ok(
		full.width > after.width &&
			full.height > after.height &&
			full.x >= 0 &&
			full.y >= 0,
		JSON.stringify(full),
	);
	await expect(note).toHaveValue("Keep this");
	await click("Restore notes");
	assert.deepEqual(await box(), after);
	await click("Close notes");
	await click("Notes");
	await expect(note).toBeFocused();
	assert.deepEqual(await box(), after);
	await win.getByRole("button", { name: "Resize notes" }).dblclick();
	await expect.poll(async () => (await box()).height).toBe(before.height);
	await expect(note).toHaveValue("Keep this");
	await d.close();
});
