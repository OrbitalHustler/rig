import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";

function button(p, name) {
	return p.getByRole("button", { name, exact: true });
}
async function held(p, target, hash, changed) {
	await target.hover();
	await p.mouse.down();
	await p.evaluate((h) => {
		location.hash = h;
	}, hash);
	await changed();
	await p.mouse.up();
}
export async function writing(visit, proof, width) {
	const p = await visit("write", width);
	const field = p.getByRole("textbox");
	const log = p.locator(".read-log");
	await expect(button(p, "Send after this reply")).toBeDisabled();
	await expect(button(p, "Send now")).toHaveCount(0);
	await expect(p.locator(".reply-dots")).toBeVisible();
	await p.screenshot({ path: join(proof, `write-${width}.png`) });
	const top = () => log.evaluate((el) => el.scrollTop);
	const entryY = () =>
		log.evaluate(
			(el) =>
				el.querySelector(".read-entry:last-child").getBoundingClientRect().top,
		);
	await log.evaluate((el) => {
		el.scrollTop -= 250;
	});
	await expect(p.locator(".read-latest")).toBeVisible();
	const before = await top();
	const y = await entryY();
	const h = async () => (await field.boundingBox()).height;
	const single = await h();
	await field.fill("   ");
	await expect(button(p, "Send now")).toHaveCount(0);
	await field.fill("A route");
	await expect(button(p, "Send now")).toBeEnabled();
	await field.dispatchEvent("keydown", { key: "Enter", repeat: true });
	await expect(field).toHaveValue("A route");
	await field.press("Shift+Enter");
	await expect(field).toHaveValue("A route\n");
	assert((await h()) > single);
	await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
	await expect(field).toHaveValue("A route\n");
	await field.fill("Route details\n".repeat(80));
	assert((await h()) >= 320 && (await h()) <= 340);
	assert(await field.evaluate((e) => e.scrollHeight > e.clientHeight));
	assert.equal(await top(), before);
	assert.equal(await entryY(), y);
	await p.setViewportSize({ width, height: 660 });
	assert(Math.abs((await h()) - 660 * 0.33) < 2);
	await p.setViewportSize({ width, height: 1000 });
	await field.fill("Check the tide");
	await p.locator(".read-latest").click();
	await p.getByRole("link", { name: "Open Map checks" }).last().click();
	await button(p, "← Back").click();
	await expect(field).toHaveValue("Check the tide");
	await held(p, button(p, "Stop reply"), "next", () =>
		expect(p.getByText("Next turn")).toBeVisible(),
	);
	await expect(button(p, "Stop reply")).toBeEnabled();
	await field.press("Control+Enter");
	await expect(p.locator(".outgoing")).toContainText("Sending…");
	await field.fill("Check the ferry");
	await expect(p.locator(".outgoing")).toHaveCount(0);
	await expect(p.getByText("Check the tide", { exact: true })).toHaveCount(1);
	if (width === 760) await button(p, "Send after this reply").click();
	else await field.press("Enter");
	await expect(p.locator(".outgoing")).toContainText("Queued");
	await field.fill("Next draft");
	await button(p, "Stop reply").click();
	await expect(button(p, "Stopping…")).toBeDisabled();
	await expect(p.locator(".outgoing")).toContainText("Waiting for you");
	await expect(field).toHaveValue("Next draft");
	await expect(button(p, "Send")).toBeEnabled();
	await button(p, "Queue").click();
	await expect(p.locator(".waiting")).toContainText(
		"2 messages wait until you resume or send.",
	);
	await field.fill("Keep this draft");
	await p.screenshot({ path: join(proof, `held-${width}.png`) });
	await button(
		p.locator(".outgoing").filter({ hasText: "Next draft" }),
		"Remove",
	).click();
	await expect(p.locator(".waiting")).toContainText("1 message waits");
	await expect(p.getByText("Next draft", { exact: true })).toHaveCount(0);
	await expect(field).toHaveValue("Keep this draft");
	if (width === 760) {
		await button(p, "Resume").click();
		await expect(field).toHaveValue("Keep this draft");
	} else {
		await field.press("Control+Enter");
		await expect(
			p
				.locator(".read-entry .read-message:not(.outgoing)")
				.getByText("Keep this draft", { exact: true }),
		).toHaveCount(1);
		await expect(p.locator(".outgoing")).toContainText("Queued");
	}
	await expect(p.locator(".outgoing")).toHaveCount(0, { timeout: 8000 });
	await expect(p.getByText("Check the ferry", { exact: true })).toHaveCount(1);
	await field.fill("Interrupted while sending");
	await field.press("Control+Enter");
	await button(p, "Stop reply").click();
	await expect(p.locator(".outgoing")).toContainText(
		"This may not have arrived",
	);
	const pending = p.locator(".outgoing");
	await expect(pending.locator("small")).toHaveText(
		"This may not have arrived",
	);
	const original = await pending.locator("..").getAttribute("data-moment");
	await button(p, "Resume").click();
	await expect(button(p, "Stop reply")).toBeEnabled();
	await field.fill("After resuming");
	await field.press("Control+Enter");
	await expect(pending).toHaveCount(1);
	await expect(p.locator(".read-entry").last()).toContainText("After resuming");
	await expect(pending.locator("..")).toHaveAttribute("data-moment", original);
	await p.evaluate(() => {
		location.hash = "confirmed";
	});
	await expect(pending).toHaveCount(0);
	const old = p
		.locator(".read-entry")
		.filter({ hasText: "Interrupted while sending" });
	await expect(old).toHaveCount(1);
	await expect(old).toHaveAttribute("data-moment", original);
	await expect(p.locator(".read-entry").last()).toContainText("After resuming");
	await p.close();

	const cut = await visit("cut", width);
	await expect(cut.locator(".read-status")).toContainText("Cut off");
	await button(cut, "Resume").click();
	await button(cut, "Stop reply").click();
	await expect(button(cut, "Resume")).toBeEnabled();
	for (const text of ["First instruction", "Second instruction"]) {
		await cut.getByRole("textbox").fill(text);
		await cut.getByRole("textbox").press("Control+Enter");
	}
	await expect(cut.locator(".outgoing")).toHaveCount(0);
	await expect(cut.locator(".read-entry").nth(-2)).toContainText(
		"First instruction",
	);
	await expect(cut.locator(".read-entry").last()).toContainText(
		"Second instruction",
	);
	await cut.close();

	const q = await visit("permission", width);
	const dot = q.locator(".read-header .db-badge i");
	await expect(dot).toHaveCSS("background-color", "rgb(236, 179, 84)");
	const first = q.locator(".permission").first();
	await q.screenshot({ path: join(proof, `permission-${width}.png`) });
	await expect(first).toContainText("maps.example.org");
	await expect(first.locator("pre")).toContainText(
		"--report reports/links.json",
	);
	await held(q, button(first, "Allow"), "resolved", () =>
		expect(first).toContainText("proof.pdf"),
	);
	await held(q, button(first, "Allow"), "restart", () =>
		expect(first).toContainText("maps.example.org"),
	);
	await expect(q.getByText("Allowed once")).toHaveCount(0);
	await q.evaluate(() => {
		location.hash = "offline";
	});
	await expect(button(first, "Deny")).toBeDisabled();
	await expect(button(first, "Allow")).toBeDisabled();
	await expect(button(q, "Stop reply")).toBeDisabled();
	await q.reload();
	const last = q.locator(".permission").last();
	await button(last, "Allow").click();
	await expect(button(last, "Deny")).toBeDisabled();
	await expect(q.locator(".permission")).toHaveCount(1);
	await expect(first).toContainText("maps.example.org");
	await button(first, "Deny").click();
	await expect(q.locator(".permission")).toHaveCount(0);
	await expect(q.getByText("Allowed once")).toHaveCount(1);
	await expect(q.getByText("Denied")).toHaveCount(1);
	await expect(button(q, "Stop reply")).toBeEnabled();
	await expect(dot).toHaveCSS("background-color", "rgb(95, 191, 138)");
	await q.close();

	const r = await visit("controls", width);
	await expect(r.locator(".permission pre")).toContainText("⟦U+202E⟧");
	await expect(r.locator(".permission pre")).toContainText("echo last");
	await button(r, "Deny").scrollIntoViewIfNeeded();
	assert(
		await r.locator(".permissions").evaluate((el) => {
			const command = el.querySelector("pre").getBoundingClientRect();
			const pane = el.getBoundingClientRect();
			return (
				command.bottom > pane.top &&
				command.bottom <= pane.bottom &&
				command.width >= el.querySelector("pre").scrollWidth
			);
		}),
	);
	await expect(button(r, "Allow")).toHaveCount(0);
	await expect(
		r.getByText("Answer this request in the terminal."),
	).toBeAttached();
	await r.close();

	const uncertain = width === 1440;
	const u = await visit(uncertain ? "uncertain" : "refused", width);
	const draft = u.getByRole("textbox");
	await draft.fill("Give me a proof");
	await draft.press("Control+Enter");
	await draft.fill("A different draft");
	if (uncertain)
		await expect(u.locator(".outgoing")).toContainText("Checking…");
	await expect(u.locator(".outgoing")).toContainText(
		uncertain ? "This may not have arrived" : "Not sent",
	);
	await button(u, "Send again").click();
	if (uncertain) {
		await expect(u.getByText("This could send a duplicate.")).toBeVisible();
		await button(u, "Send anyway").click();
	}
	await expect(u.locator(".outgoing")).toHaveCount(0);
	await expect(draft).toHaveValue("A different draft");
	await expect(u.getByText("Give me a proof", { exact: true })).toHaveCount(1);
	await u.close();
	const same = await visit("uncertain", width);
	const text = same.getByRole("textbox");
	await text.fill("Earlier");
	await text.press("Control+Enter");
	await expect(same.locator(".outgoing")).toContainText(
		"This may not have arrived",
	);
	await text.fill("Later");
	await text.press("Control+Enter");
	await expect(same.locator(".outgoing")).toHaveCount(1);
	const userRun = same.locator(".read-run").last();
	await expect(
		userRun.locator(".read-entry").last().locator("time[data-tip]"),
	).toHaveCount(1);
	await same.evaluate(() => {
		location.hash = "confirmed";
	});
	await expect(same.locator(".outgoing")).toHaveCount(0);
	await expect(userRun.locator("time[data-tip]")).toHaveCount(1);
	await expect(userRun.locator(".read-entry").first()).toContainText("Earlier");
	await expect(userRun.locator(".read-entry").last()).toContainText("Later");
	await same.close();
}
