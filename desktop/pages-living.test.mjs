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

test("Living document keeps history separate from the note", async (t) => {
	const d = desktop(t);
	const w = await d.launch(d.profile, undefined, [1440, 900]);
	await d.create();
	await d.title().fill("Investigation");
	await d.body().fill("Private note");
	await d.saved();
	const click = (name) =>
		w.getByRole("button", { name, exact: true }).click({ timeout: 5000 });
	await click("Living document");
	await click("＋ Add section");
	await w.getByLabel("Section title").fill("When did it start?");
	await w.getByLabel("Section Markdown").fill("The incident notes say 09:15.");
	await click("Save section");
	const doc = w.getByRole("dialog", { name: "Living document" });
	await expect(doc).toContainText("09:15");
	await doc.getByRole("button", { name: "Edit", exact: true }).click();
	await w.getByLabel("Section Markdown").fill("Logs show 09:42.");
	await click("Save section");
	await expect(doc).toContainText("09:42");
	await doc.getByRole("button", { name: "Close", exact: true }).click();
	await expect(d.body()).toContainText("Private note");
	await click("Living document");
	await w.getByLabel("Document history").selectOption("1");
	await expect(doc).toContainText("09:15");
	await click("Return to latest");
	await expect(doc).toContainText("09:42");
	if (process.env.LIVING_SCREENSHOT)
		await w.screenshot({ path: process.env.LIVING_SCREENSHOT });
});
test("Main receives a document request and returns a proposal to its original thread", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const w = await d.launch(d.profile, undefined, [1440, 900]);
	await d.create();
	await d.title().fill("Investigation");
	await d.saved();
	await seedChat(w);
	await expect(w.locator(".session-open")).toBeVisible();
	const main = w.getByLabel("Main conversation", { exact: true });
	if (await main.count()) await main.selectOption({ index: 1 });
	await expect(main).toHaveCount(0);
	const [thread] = daemon.threads.values();
	thread.turns = [assignmentTurn(crypto.randomUUID(), "Read the ticket")];
	daemon.changed(thread);
	daemon.add = (params, reply) => {
		const text = params.input[0].text;
		const request = text.match(/"request":"([^"]+)"/)?.[1];
		const turn = assignmentTurn(params.clientUserMessageId, text);
		turn.items.push({
			type: "agentMessage",
			phase: "final_answer",
			text: JSON.stringify({
				request,
				text: "Check the source.",
				changes: [
					{ section: 0, title: "Timeline", body: "Reported at 09:15 UTC." },
				],
			}),
		});
		thread.turns.push(turn);
		reply({ queuedSubmission: { ...params, id: "doc" } });
		daemon.changed(thread);
	};
	await w
		.getByRole("button", { name: "Living document" })
		.click({ timeout: 5000 });
	const doc = w.locator(".living");
	const click = (name) =>
		doc.getByRole("button", { name, exact: true }).click({ timeout: 6000 });
	await doc.getByLabel("Message Main").fill("Check the incident");
	await click("Send");
	await click("＋ New thread");
	await doc.getByLabel("Message Main").fill("Preserve this draft");
	await click("Check the incident");
	await expect(doc).toContainText("Check the source.", { timeout: 13000 });
	await click("＋ New thread");
	await expect(doc.getByLabel("Message Main")).toHaveValue(
		"Preserve this draft",
	);
	await click("Check the incident");
	await click("Accept");
	await expect(doc).toContainText("1. Timeline");
	await click("Edit");
	await w.getByLabel("Section Markdown").fill("Verified at 09:42 UTC.");
	await click("Save section");
	await w.getByLabel("Document history").selectOption("2");
	await expect(doc.locator("del")).toContainText(["Reported"]);
	await expect(doc.locator("ins").last()).toContainText("42");
});

test("An unrelated change leaves a proposal valid, editing the same section blocks it", async () => {
	const { project, stale, answer } = await import("./living/model.ts");
	const events = [];
	function record(event) {
		events.push({
			event: { thread: "a", ...event },
			seq: events.length + 1,
			at: 0,
		});
	}
	const patch = { section: 1, title: "When", body: "09:42" };
	record({ kind: "edit", patch: { ...patch, section: 0, body: "09:15" } });
	const ask = { thread: "a", kind: "ask", id: "first", base: 1, text: "When?" };
	record(ask);
	const result = { request: "first", changes: [patch], text: "Logs found" };
	const reply = answer(
		{
			id: "turn",
			items: [
				{
					kind: "message",
					from: "agent",
					parts: [{ kind: "text", text: JSON.stringify(result) }],
				},
			],
		},
		ask,
	);
	expect(reply.thread).toBe("a");
	record(reply);
	record({
		kind: "edit",
		thread: "b",
		patch: { section: 0, title: "Who", body: "Client A" },
	});
	expect(stale(events, ask.id, patch)).toBe(false);
	record({ kind: "edit", thread: "b", patch: { ...patch, body: "Unknown" } });
	expect(stale(events, ask.id, patch)).toBe(true);
	const { versions, sections } = project(events);
	expect(versions).toHaveLength(3);
	expect(versions[0].sections[0].body).toBe("09:15");
	expect(sections[0].body).toBe("Unknown");
});
