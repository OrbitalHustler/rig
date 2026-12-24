import { join } from "node:path";
import { expect } from "@playwright/test";

function button(p, name) {
	return p.getByRole("button", { name, exact: typeof name === "string" });
}
async function event(p, hash) {
	await p.evaluate((value) => {
		location.hash = value;
	}, hash);
}
export async function questions(visit, proof, width) {
	const p = await visit("questions", width);
	const panel = p.locator(".question-sheet");
	const field = panel.getByRole("textbox");
	const inbox = button(p, /^Inbox/);
	const shot = (name) =>
		p.screenshot({ path: join(proof, `questions-${name}-${width}.png`) });
	await expect(panel.locator(".question-marks button")).toHaveCount(10);
	await shot("one");
	const batch = p.locator("details.read-work");
	await expect(batch.locator("summary")).toHaveText("Asked 10 questions");
	await expect(batch).not.toHaveAttribute("open", "");
	await batch.locator("summary").click();
	await expect(batch.locator("li")).toHaveCount(10);
	await batch.locator("summary").click();
	await expect(panel.locator(".question-fold svg")).toBeVisible();
	await button(panel, /^Question 10:/).click();
	await expect(panel.locator("h2")).toContainText("back cover");
	await button(panel, /^Question 1:/).click();
	await button(panel, "Dune path").click();
	await expect(panel.locator("h2")).toContainText("tide table");
	await field.fill("Add the office phone number");
	await button(panel, "Link only").click();
	await expect(field).toHaveValue("Add the office phone number");
	await button(panel, "Next").click();
	await button(panel, "Yes").click();
	await button(panel, "See all").click();
	await button(panel, /Include Keep the ferry/).click();
	await expect(button(panel, "Send 2 answers")).toBeVisible();
	await shot("all");
	await button(panel, /^Question 3:/).click();
	await field.fill("Excluded draft");
	await button(panel, "No").click();
	await expect(button(panel, "Send 2 answers")).toBeVisible();
	await button(panel, "Collapse questions").click();
	await expect(panel.locator(".question-all")).toHaveCount(0);
	await expect(button(panel, "Send 2 answers")).toBeVisible();
	const chat = p.getByRole("textbox", { name: "Message" });
	await chat.fill("A chat message");
	await chat.press("Enter");
	await expect(p.locator(".outgoing")).toHaveCount(0);
	await expect(button(panel, "Send 2 answers")).toBeVisible();
	await p.reload();
	await expect(button(panel, "Send 2 answers")).toBeVisible();
	await button(panel, /^Question 2:/).click();
	await expect(field).toHaveValue("Add the office phone number");
	await button(panel, "Show where it asked").click();
	await expect(batch.locator("li:focus")).toContainText("tide table");
	await expect(batch.locator("li:focus")).toBeVisible();
	await shot("asked");
	await expect(p.locator(".read-entry:focus")).toBeInViewport();
	await button(panel, "Send 2 answers").click();
	await expect(p.locator(".question-count")).toHaveText("8 questions");
	await expect(
		p.locator(".read-message[data-voice=user]").last(),
	).toContainText("Dune path");
	await expect(
		p.locator(".read-message[data-voice=user]").last(),
	).toContainText("office phone number");
	await expect(
		p.locator(".read-message[data-voice=user]").last(),
	).not.toContainText("ferry crossing");
	await expect(
		p.locator(".read-message[data-voice=user]").last(),
	).toContainText("Link only");
	await button(panel, /^Question 1:/).click();
	await expect(field).toHaveValue("Excluded draft");
	await expect(button(panel, "No")).toHaveAttribute("aria-pressed", "true");
	await expect(inbox).toContainText("4");
	await inbox.click();
	await shot("inbox");
	const mail = p.locator(".card-inbox");
	await expect(mail.getByText("Read", { exact: true })).toHaveCount(3);
	await expect(mail.getByText(/After the print proof/)).toBeVisible();
	await expect(mail.getByText(/Added a 4 mm margin/)).toBeVisible();
	await button(mail, "Edit").click();
	await mail.getByRole("textbox").fill("Use the new names");
	await button(p, "Chat").click();
	await inbox.click();
	await expect(mail).toContainText("Keep the names");
	await button(mail, "Edit").click();
	await expect(mail.getByRole("textbox")).toHaveValue("Use the new names");
	await button(mail, "Put back").click();
	await button(mail, "Use the new names").click();
	await expect(p.locator(".read-entry:focus")).toContainText(
		"Updated · Use the new names",
	);
	await inbox.click();
	await button(mail, "Send now").click();
	await expect(button(mail, "Edit")).toHaveCount(0);
	await button(mail, /Check the margins/).click();
	await expect(p.locator(".read-entry:focus")).toContainText(
		"Check the margins",
	);
	await button(p, "When it has time").click();
	await chat.fill("An extra note");
	await chat.press("Enter");
	await inbox.click();
	await button(mail, "Edit").click();
	await mail.getByRole("textbox").fill("Unsaved note version");
	await p.reload();
	await inbox.click();
	const extra = mail.locator("article").filter({ hasText: "An extra note" });
	await button(extra, "Edit").click();
	await expect(mail.getByRole("textbox")).toHaveValue("Unsaved note version");
	await button(mail, "Leave it as it was").click();
	await button(extra, "Remove").click();
	await expect(mail.getByText(/✓ Removed/)).toBeVisible();
	await p.close();
	const agent = await visit("questions", width);
	const list = agent.locator(".card-inbox");
	await button(agent, /^Inbox/).click();
	await button(list, "Edit").click();
	await list.getByRole("textbox").fill("Saturday only");
	await event(agent, "read");
	await button(list, "Put back").click();
	await expect(button(list, "Edit")).toBeEnabled();
	await event(agent, "away");
	await event(agent, "read");
	await expect(button(list, "Edit")).toHaveCount(0);
	await expect(list.locator("article").first()).toContainText("Read");
	await expect(list.locator("article").first()).toContainText("Saturday only");
	await agent.close();
	const broken = await visit("withdrawn", width);
	async function heldNote(r) {
		await button(r, "Stop").click();
		await expect(button(r, "Resume")).toBeEnabled();
		await button(r, /^Inbox/).click();
		await button(r, "Send now").click();
		await button(r, "Chat").click();
	}
	await heldNote(broken);
	await expect(broken.locator(".card-warning")).toContainText("Resume");
	await broken.evaluate(() => {
		const original = Storage.prototype.setItem;
		window.restoreStorage = () => {
			Storage.prototype.setItem = original;
		};
		Storage.prototype.setItem = () => {
			throw new Error("Storage full");
		};
	});
	const unsaved = broken.locator(".question-sheet textarea");
	await unsaved.fill("Keep my answer");
	await expect(broken.locator(".card-warning")).toContainText(
		"Keep this window open",
	);
	await button(broken, "Send answer").click();
	await expect(unsaved).toHaveValue("Keep my answer");
	await expect(broken.locator(".card-warning")).toContainText("Nothing sent");

	await broken.evaluate(() => window.restoreStorage());
	await button(broken, "Send answer").click();
	await expect(broken.locator(".retained")).toContainText("Keep my answer");
	await broken.reload();
	await expect(broken.locator(".retained")).toContainText("Keep my answer");
	await broken.close();

	const single = await visit("questions", width);
	for (let i = 0; i < 10; i++) {
		await single.locator(".question-marks button").nth(i).click();
		await single.locator(".question-sheet textarea").fill(`Answer ${i}`);
	}
	await button(single, "See all").click();
	await single.locator(".question-tick").last().click();
	await button(single, "Send 9 answers").click();
	await single.locator(".question-row").click();
	await button(single, "Review").click();
	await single.locator(".question-tick").click();
	await button(single, "Send answer").click();
	await expect(single.locator(".question-sheet")).toHaveCount(0);
	await single.close();

	const link = await visit("questions", width);
	await button(link, "Dune path").click();
	await button(link, "Stop").click();
	await expect(button(link, "Resume")).toBeEnabled();
	const message = link.getByRole("textbox", { name: "Message" });
	await message.fill("Start again");
	await message.press("Enter");
	await button(link, "Send answer").click();
	await expect(link.locator(".outgoing")).toHaveCount(0);
	await button(link, /^Inbox/).click();
	await button(link, /^Which walk/).click();
	await expect(link.locator(".read-entry:focus")).toContainText("Dune path");
	await button(link, /^Inbox/).click();
	await button(link, /^Keep the names/).click();
	await expect(link.locator(".read-entry:focus")).toContainText("old map");
	await link.close();
	const r = await visit("withdrawn", width);
	await button(r, "Show where it asked").click();
	await expect(r.locator(".read-entry:focus")).toHaveText(/Which walk/);
	await expect(r.locator("summary.work-toggle")).toContainText(
		"Asked 9 questions",
	);
	if (width === 760) await heldNote(r);
	await button(r, "Dune path").click();
	await button(r, "Link only").click();
	await button(r, "Send 2 answers").click();
	await expect(r.locator(".card-warning")).toContainText(
		"Taken back · answer not sent",
	);
	await expect(r.locator(".card-warning")).toContainText("Dune path");
	await expect(button(r, /^Inbox/)).toContainText("3");
	await button(r, /^Inbox/).click();
	await expect(r.locator(".card-inbox")).toContainText("Link only");
	await expect(r.locator(".card-inbox")).not.toContainText("Dune path");
	if (width === 1440) await heldNote(r);
	await expect(r.locator(".retained")).toContainText("Dune path");
	await r.reload();
	await expect(r.locator(".retained")).toContainText("Dune path");
	await r.close();

	const c = await visit("native", width);
	const send = button(c, "Send to Codex");
	await expect(send).toBeDisabled();
	await button(c, /^Dune path/).click();
	await expect(send).toBeDisabled();
	await button(c, /^Link only/).click();
	await send.hover();
	await c.mouse.down();
	await event(c, "reissue");
	await expect(send).toBeDisabled();
	await c.mouse.up();
	await expect(c.locator(".card-warning")).toContainText("Dune path");
	await button(c, /^Dune path/).click();
	await c.locator(".question-sheet textarea").fill("New request draft");
	await c.reload();
	await expect(c.locator(".retained")).toContainText("Link only");
	await button(c, /^Question 2:/).click();
	await expect(c.locator(".question-sheet textarea")).toHaveValue(
		"New request draft",
	);
	await expect(button(c, /^Link only/)).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	await button(c, /^Full table/).click();
	await send.click();
	await expect(c.locator(".question-sheet")).toHaveCount(0);
	await expect(button(c, /^Inbox/)).toContainText("2");
	await c.close();
}
