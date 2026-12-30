import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	activePair,
	desktop,
	fixtureDatabase,
	fixtures,
	seedTree,
	sharedDaemon,
} from "./fixture-pages.mjs";

test("Ready chats retain separate drafts, focus and effort across Main changes, resize and restart", async (t) => {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	const queue = [];
	daemon.add = (params, reply) => {
		const queuedSubmission = { ...params, id: "first" };
		queue.push(queuedSubmission);
		daemon.queue = queue;
		reply({ queuedSubmission });
	};
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	let w = await d.launch(d.profile, undefined, [1420, 895]);
	const button = (name) => w.getByRole("button", { name, exact: true });
	const field = () => w.locator(".here textarea:visible");
	const main = () => w.getByLabel("Main conversation", { exact: true });
	const effort = () => w.getByLabel("Reasoning effort", { exact: true });
	await d.create();
	await d.title().fill("Release checklist");
	await d.body().fill("Keep the public release notes and test plan separate.");
	await d.saved();
	await expect(w.locator(".node-page textarea")).toHaveCount(0);
	await d.shot("empty");
	await button("Create conversation").click();
	await expect(field()).toBeFocused();
	await expect(w.locator(".here .from-home")).toHaveText("Main");
	await expect(w.locator(".here .activity")).toHaveText("Ready");
	await d.shot("created");
	await effort().selectOption("high");
	await field().fill("Review the landing page");
	await button("New conversation").click();
	await expect(field()).toBeFocused();
	await expect(field()).toHaveValue("");
	await effort().selectOption("medium");
	await field().fill("Check registration");
	const [a, b] = await main()
		.locator("option")
		.evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean));
	assert.notEqual(a, b);
	await expect(main()).toHaveValue(a);
	await main().selectOption(b);
	await expect(main()).toHaveValue(b);
	await d.close();
	w = await d.launch(d.profile, undefined, [1420, 895]);
	await w.locator("#page-1").click();
	await expect(main()).toHaveValue(b);
	async function open(key, text, level) {
		await main().selectOption(key);
		await expect(main()).toHaveValue(key);
		await w.locator(".main-chat button").click();
		await expect(field()).toHaveValue(text);
		await expect(effort()).toHaveValue(level);
	}
	await open(a, "Review the landing page", "high");
	await open(b, "Check registration", "medium");
	await d.resize(850, 770);
	await expect(field()).toBeInViewport({ ratio: 1 });
	await expect(button("Send")).toBeInViewport({ ratio: 1 });
	await d.shot("narrow");
	const pane = w.locator(".here");
	await pane.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect(field()).not.toBeInViewport({ ratio: 1 });
	await d.resize(850, 780);
	await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(0);
	await d.resize(1420, 895);
	assert.equal(daemon.threads.size, 0);
	await field().press("Enter");
	await expect.poll(() => queue.length, { timeout: 14000 }).toBe(1);
	assert.deepEqual(queue[0].input, [
		{ type: "text", text: "Check registration" },
	]);
	await open(a, "Review the landing page", "high");
	await main().selectOption("");
	await expect(main()).toHaveValue("");
	await button("New conversation").click();
	await expect(field()).toHaveValue("");
	await expect(main()).toHaveValue("");
	assert.equal(daemon.threads.size, 1);
	await d.shot("many");
	await d.close();
});

test("isolated node refresh and title suggestions through the desktop bridge", async (t) => {
	const d = desktop(t);
	const w = await d.launch();
	await d.create();
	await d.title().fill("Draft");
	await d.body().fill("Use the eastern crossing in winter.");
	await d.saved();
	// Replace only the final provider boundary, keeping real IPC, source selection and commit.
	await d.evaluateHandle(() => {
		const keeper = process.mainModule.require(
			`${process.cwd()}/desktop/journal-keeper.cjs`,
		);
		globalThis.calls = [];
		keeper.run = async (input, _signal, prompt) => {
			globalThis.calls.push(JSON.parse(input));
			if (prompt.outputSchema.properties.summary)
				return {
					answer: {
						summary: "Take the eastern crossing in winter.",
						title: "Winter crossings",
					},
				};
			return {
				answer: {
					titles: [
						"Winter route",
						"Ferry plan",
						"Winter route",
						"East crossing",
						"Extra",
					],
				},
			};
		};
	});
	const button = (name) => w.getByRole("button", { name, exact: true });
	const names = w.getByRole("dialog", { name: "Title suggestions" });
	await button("Summarize node").click();
	await expect(w.locator(".node-summary")).toContainText(
		"Take the eastern crossing",
	);
	await expect(w.locator(".node-summary time")).toHaveCount(1);
	await expect(w.locator(".node-summary time")).toBeVisible();
	const controls = w.locator(".summary-actions");
	await expect(controls.locator("span")).toHaveText(/^Updated /);
	await expect
		.poll(() =>
			controls.evaluate((el) => {
				const [button, stamp] = Array.from(el.children, (child) =>
					child.getBoundingClientRect(),
				);
				return Math.abs(
					(button.top + button.bottom - stamp.top - stamp.bottom) / 2,
				);
			}),
		)
		.toBeLessThan(1);
	await d.shot("summary");
	await button("Suggest titles for this node").click();
	await expect(button("Winter crossings")).toBeVisible();
	await names.getByLabel("Naming hint").fill("Include winter");
	await button("Try again").click();
	await expect(names.locator("section button")).toHaveText([
		"Winter route",
		"Ferry plan",
		"East crossing",
	]);
	await d.shot("names");
	await button("Winter route").click();
	await expect(d.title()).toHaveValue("Winter route");
	await d.saved();
	await button("Lock title for this node").click();
	await expect(button("Unlock title for this node")).toBeVisible();
	await button("Refresh summary").click();
	const db = fixtureDatabase(d.database);
	t.after(() => db.close());
	await expect
		.poll(
			() => db.prepare("SELECT generation FROM node_review").get()?.generation,
		)
		.toBe(2);
	assert.equal(
		db.prepare("SELECT proposed FROM node_review").get().proposed,
		null,
	);
	await expect(button("Suggest titles for this node")).toHaveCount(0);
	await button("Create conversation").click();
	await button("Suggest titles for this conversation").click();
	await names.getByLabel("Edit title").fill("Test the ferry");
	await names.getByText("Save", { exact: true }).click();
	await expect(w.locator(".here .session-open")).toContainText(
		"Test the ferry",
	);
	await button("Suggest titles for this conversation").click();
	await button("Suggest").click();
	await button("Ferry plan").click();
	await expect(w.locator(".here .session-open")).toContainText("Ferry plan");
	await button("Lock title for this conversation").click();
	await expect(button("Unlock title for this conversation")).toBeVisible();
	await button("Edit conversation title").click();
	await expect(button("Suggest")).toHaveCount(0);
	await names.getByLabel("Edit title").fill("Morning ferry");
	await names.getByText("Save", { exact: true }).click();
	await expect(w.locator(".here .session-open")).toContainText("Morning ferry");
	await expect(button("Unlock title for this conversation")).toBeVisible();
	const calls = await (
		await d.evaluateHandle(() => globalThis.calls)
	).jsonValue();
	assert.equal(calls.length, 4);
	assert.equal(calls[1].hint, "Include winter");
	assert.equal(calls[2].summary, "Take the eastern crossing in winter.");
	assert.equal(calls[2].locked, true);
	assert.equal(calls[3].evidence.title, "Test the ferry");
	await d.close();
});

test("moving a Ready Main keeps the draft and launch node without appointing another Main", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Crossing", "", null],
		[2, "b", "Ferry", "", null],
	]);
	const daemon = await sharedDaemon(t, d.home);
	const w = await d.launch();
	const button = (name) => w.getByRole("button", { name, exact: true });
	await w.locator("#page-1").click();
	await button("Create conversation").click();
	const field = w.locator(".here textarea:visible");
	await field.fill("Check the timetable");
	await expect(button("Working nodes")).toHaveText("Home");
	await button("Working nodes").click();
	await expect(
		w.getByText("Work links become available after the first message."),
	).toBeVisible();
	await w.getByLabel("Conversation home").selectOption("2");
	await button("Move home").click();
	await expect(field).toHaveCount(0);
	await w.locator("#page-2").click();
	const main = w.getByLabel("Main conversation", { exact: true });
	await expect(main).toHaveValue("");
	await w.locator(".here .session-open").click();
	await expect(field).toHaveValue("Check the timetable");
	await expect(w.locator(".started-on")).toContainText("original node #1");
	await field.press("Enter");
	await expect.poll(() => daemon.threads.size, { timeout: 14000 }).toBe(1);
	await expect(w.locator(".here .activity")).not.toHaveText("Ready");
	await expect(main).toHaveValue("");
	await d.close();
});

test("CLI worker placement inherits home once or records an explicit node and visit", async (t) => {
	const { d, actor } = await activePair(t);
	d.inspect((db) =>
		db.exec("INSERT INTO pages(id,token,title) VALUES(2,'second','Other')"),
	);
	for (const explicit of [false, true]) {
		const id = crypto.randomUUID();
		const args = [
			"add",
			"--name",
			"Reviewer",
			"--why",
			"Check timing",
			"--request-id",
			id,
			"--profile",
			d.profile,
		];
		if (explicit) args.push("--node", "2");
		const receipt = await d.invoke(args, actor);
		assert.equal(receipt.code, 0, JSON.stringify(receipt));
		assert.deepEqual(await d.invoke(args, actor), receipt);
		const list = await d.invoke(["list", "--profile", d.profile]);
		const worker = list.conversations.find((row) => row.id === id);
		assert.equal(worker.home, explicit ? 2 : 1);
		assert.deepEqual(worker.nodes, explicit ? [2] : []);
		assert.equal(worker.main, undefined);
		assert.equal(worker.pilot, 1);
	}
	assert.equal(d.daemon.threads.size, 4);
});
