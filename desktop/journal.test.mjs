import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { openRenderer } from "./renderer-fixture.mjs";

function fixture({ dashboard, extra = 0 }) {
	const rows = [
		"a",
		"b",
		...Array.from({ length: extra }, (_, i) => String(i)),
	].map((key, i) => ({
		key,
		nodes: [1],
		number: i + 1,
		name: "Two-tab refresh",
		provider: "codex",
		cwd: "/example",
		bound: true,
	}));
	const pages = [
		{
			id: 1,
			parent: null,
			title: "Authentication",
			body: "Check token rotation.",
		},
	];
	function turn(n) {
		return {
			id: String(n),
			status: "completed",
			messages: [
				{ role: "user", texts: [`Question ${n}`] },
				{ role: "assistant", text: `Answer ${n}` },
			],
		};
	}
	function entry(from, to, body) {
		return {
			from,
			to,
			body,
			timestampMs: Date.UTC(2026, 11, 20, 9, to),
			firstTurnId: String(from + 1),
			lastTurnId: String(to),
			fingerprint: "fixture",
		};
	}
	window.entries = [
		entry(0, 1, "Only the first tab stays signed in. <img src=x>"),
		entry(1, 2, null),
		entry(
			1,
			4,
			"Both tabs submitted the same token. The second request cleared the new session.",
		),
		entry(
			4,
			5,
			"Both tabs now share a lock and recheck the session before refreshing.",
		),
		entry(
			5,
			7,
			"Can a tab close mid-refresh? The server might rotate the token before the first tab saves it.",
		),
	];
	pages.push(
		...[2, 3].map((id) => ({ id, parent: null, title: "Overview", body: "" })),
	);
	let links = [];
	window.calls = [];
	window.auto = { version: "test", off: true, enabled: false, held: false };

	window.pages = {
		journalLinks: async (page, rig) => ({
			incoming: links
				.filter((l) => l.page === page)
				.map((l) => ({
					rig: l.rig,
					entry: window.entries.find((e) => e.to === l.to),
				})),
			outgoing: links.filter((l) => l.rig === rig),
		}),
		setJournalLink: async (page, { rig, to, linked }) => {
			links = links.filter(
				(l) => l.page !== page || l.rig !== rig || l.to !== to,
			);
			if (linked) links.push({ page, rig, to });
			if (window.loseReceipt) throw Error();
			return true;
		},
		onClose(drain) {
			this.close = drain;
		},
		remember: async () => {},
		journalAuto: async (id, change) => {
			if (id !== "a") return { off: true };
			if (change)
				window.auto = {
					version: "test",
					held: change.mode === "pause" && window.auto.held,
					running: change.mode === "pause" && window.auto.running,
					enabled: change.mode === "enable",
				};
			return { ...window.auto, observed: window.entries.at(-1)?.to };
		},
		list: async () => ({
			drafts: [],
			sequence: 0,
			rows,
			tree: {
				pages: pages.map((p) => ({ ...p, revision: 1 })),
				treeVersion: 0,
				undo: null,
			},
			layout: null,
		}),
		dashboard: async () => dashboard,
		onDashboard: () => () => {},
		seeHistory: async () => [],
		onChange() {},
		onConnection(listener) {
			window.connection = listener;
		},
		checkpoint: async () => true,
		act: async (id, r) => {
			window.drafts ??= {};
			const drafts = window.drafts;
			if (r.kind === "edit" && !window.failReply) drafts[id] = r.text;
			return {
				snapshot: {
					change: "0",
					current: true,
					attempts: [],
					requests: [],
					draft: drafts[id] ?? "",
				},
				outcome: "applied",
			};
		},
		onTalk: () => () => {},
		talk: async () => ({
			turns: [
				{
					id: "8",
					items: [
						{
							id: "q",
							kind: "message",
							from: "user",
							atMs: null,
							parts: [{ kind: "text", text: "Question 8" }],
						},
						{
							id: "a",
							kind: "message",
							from: "agent",
							atMs: null,
							parts: [{ kind: "text", text: "Answer 8" }],
						},
					],
				},
			],
			users: [
				{
					turn: "8",
					item: "q",
					client: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
					texts: ["Question 8"],
				},
			],
			before: null,
			revision: null,
			running: null,
		}),
		journal: async (id) => {
			if (window.fail) throw Error();
			return id === "a"
				? {
						entries: window.entries,
						observed: window.entries.at(-1).to,
						published: window.entries.findLast((e) => e.body)?.to ?? 0,
					}
				: { entries: [], observed: 0, published: 0 };
		},
		journalSource: async (id, to) => {
			window.calls.push([id, to]);
			if (id === "a" && to === 4) return { turns: [turn(2), turn(3), turn(4)] };
			throw Error();
		},
		journalNow: async (id) => {
			window.calls.push(id);
			return { outcome: window.result };
		},
	};
}

test("a lost journal link reply still lets me leave All and work offline", async (t) => {
	const { page } = await openRenderer(t, { width: 1260, height: 840 }, fixture);
	const dialog = page.getByRole("dialog");
	const all = page.getByRole("button", { name: "All conversations" });
	await all.click();
	await page.locator("#page-2").click({ button: "middle" });
	await expect(all).toHaveAttribute("aria-current", "true");
	await page.locator(".session-open").first().click();
	await page.getByRole("button", { name: "Journal", exact: true }).click();
	await page.getByText("Link pages…").first().click();
	await page.evaluate(() => {
		window.pages.setJournalLink = async () => {
			window.connection(false);
			throw Error();
		};
	});
	await dialog.getByRole("checkbox").last().click();
	await expect(dialog).toContainText("unconfirmed");
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await page.locator("#page-2").click();
	await expect(page.locator("#page-2")).toHaveAttribute("aria-current", "page");
});

test("two interrupted Pauses and a hidden draft each veto close independently", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1260, height: 840 },
		fixture,
	);
	await page.locator("#page-1").click();
	await page.evaluate(() => {
		window.blocked = {};
		window.writes = [];
		window.settings = {
			a: { enabled: true, version: "a1" },
			b: { enabled: true, version: "b1" },
		};
		window.failReply = true;
		window.pages.journalAuto = async (id, change) => {
			if (!change) {
				if (id === "b" && window.unreadable) throw Error();
				return window.settings[id];
			}
			window.writes.push([id, change.mode, change.version]);
			if (window.retry) {
				window.settings[id] = { enabled: false, version: "paused" };
				return window.settings[id];
			}
			return new Promise((_, reject) => {
				window.blocked[id] = reject;
			});
		};
	});
	const click = (name) =>
		page.getByRole("button", { name, exact: true }).click();
	const dialog = page.getByRole("dialog");
	const close = () => page.evaluate(() => window.pages.close());
	for (const n of [1, 2]) {
		await page
			.getByRole("group", { name: `Codex #${n}` })
			.getByRole("button", { name: /^Two-tab/ })
			.click();
		await click("Journal");
		await click("Journal options");
		await click("Pause");
	}
	await click("Chat");
	await page
		.getByRole("textbox", { name: "Message" })
		.fill("Preserve this reply");
	await click("Close conversation");
	await page.evaluate(() => {
		window.unreadable = true;
		window.blocked.b(Error());
		window.blocked.a(Error());
	});
	await expect(dialog).toContainText("Codex #2");
	await expect(dialog).toContainText(/may still run and use Codex/);
	assert.equal(await close(), false);
	await expect(dialog).toContainText("Codex #2");
	await page.evaluate(() => {
		window.unreadable = false;
		window.settings.b.version = "b2";
		window.retry = true;
	});
	await click("Check again");
	await click("Retry pause");
	await expect(dialog).toContainText("Codex #1");
	assert.equal(await close(), false);
	await click("Keep enabled");
	await expect(dialog).toHaveCount(0);
	assert.deepEqual(await page.evaluate(() => window.writes), [
		["a", "pause", "a1"],
		["b", "pause", "b1"],
		["b", "pause", "b2"],
	]);
	assert.equal(await close(), false);
	await click("Review replies");
	await expect(dialog.locator("textarea")).toHaveValue("Preserve this reply");
	await click("Close");
	await page.evaluate(() => {
		window.failReply = false;
	});
	await click("Retry");
	await expect(page.locator("footer output")).toHaveText("Saved");
	assert.equal(await close(), true);
	assert.deepEqual(errors, []);
});

test("journal recovery preserves consent and does not resolve a replacement review", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1120, height: 760 },
		fixture,
	);
	await page.locator("#page-1").click();
	await page.evaluate(() => {
		window.approved = true;
		window.confirm = () => window.approved;
		window.pages.journalAuto = async (id, change) => {
			if (!change) return { ...window.auto };
			window.calls.push([id, change.mode, change.attempt]);
			window.approved = false;
			if (change.mode === "resolve") window.auto.attempt = "different";
			throw Error();
		};
	});
	const click = (name) =>
		page.getByRole("button", { name, exact: true }).click();
	const dialog = page.getByRole("dialog");
	await page.locator(".session-open").first().click();
	await click("Journal");
	await click("Journal options");
	await click("Enable…");
	await click("Retry enable");
	await expect(dialog).toContainText("Automatic journaling is off");
	await page.evaluate(() => {
		window.auto = {
			version: "v1",
			enabled: false,
			held: true,
			running: false,
			attempt: "original",
		};
		window.approved = true;
	});
	await click("Keep off");
	await click("Journal options");
	await click("Resolve…");
	await expect(dialog).toContainText("previous review is still unconfirmed");
	await expect(dialog.getByRole("button", { name: /Retry/ })).toHaveCount(0);
	await click("Keep paused");
	assert.deepEqual(await page.evaluate(() => window.calls), [
		["a", "enable", undefined],
		["a", "resolve", "original"],
	]);
	assert.deepEqual(errors, []);
});

test("journal in the desktop renderer", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1260, height: 840 },
		fixture,
	);
	await page.locator("#page-1").click();
	mkdirSync("artifacts", { recursive: true });
	const dir = mkdtempSync(resolve("artifacts/journal-"));
	console.log(dir);
	const panel = page.getByRole("region", { name: "Codex conversation" });
	const shot = (name) => panel.screenshot({ path: `${dir}/${name}.png` });
	const button = (name) => page.getByRole("button", { name, exact: true });
	const click = (name) => button(name).click();
	const open = (n) =>
		page
			.getByRole("group", { name: `Codex #${n}` })
			.getByRole("button", { name: /^Two-tab/ })
			.click();
	const draft = page.getByRole("textbox", { name: "Message" });
	const back = () => click("Back to journal");
	const calls = () => page.evaluate(() => window.calls);
	await open(1);
	await draft.fill("Keep this draft");
	await click("Journal");
	await click("Journal options");
	await expect(page.getByText("Reviewed through turn 7")).toBeVisible();
	await expect(panel.locator(".journal-entry button:first-of-type")).toHaveText(
		["Turns 6–7", "Turn 5", "Turns 2–4", "Turn 1"],
	);
	await expect(panel.locator("img")).toHaveCount(0);
	await shot("timeline");
	async function confirmAuto(name, pattern, accept = true) {
		const dialog = page.waitForEvent("dialog");
		const action = click(name);
		const prompt = await dialog;
		assert.match(prompt.message(), pattern);
		if (accept) await prompt.accept();
		else await prompt.dismiss();
		await action;
	}
	await confirmAuto("Enable…", /catches up.*128 KiB.*usage.*Pause/, false);
	await expect(button("Enable…")).toBeVisible();
	await confirmAuto(
		"Enable…",
		/desktop closed.*5 new completed turns or 5 minutes idle.*read-only/,
	);
	await expect(button("Pause")).toBeVisible();
	await expect(
		panel.getByText(/Automatic on · Core unavailable/),
	).toBeVisible();
	await shot("automatic");
	await button("Pause").focus();
	await page.evaluate(() => {
		window.auto.online = true;
		window.auto.running = true;
		window.auto.held = true;
	});
	await expect(panel.getByText(/Core online · Reviewing/)).toBeVisible();
	await expect(button("Pause")).toBeFocused();
	await expect(button("Resolve…")).toHaveCount(0);
	await page.evaluate(() => {
		const read = window.pages.journalAuto;
		window.pages.journalAuto = async (...args) => {
			window.pages.journalAuto = read;
			const earlier = await read(...args);
			await new Promise((resolve) => {
				window.completeSample = resolve;
			});
			return earlier;
		};
	});
	await page.waitForFunction(() => !!window.completeSample);
	await click("Pause");
	await expect(panel.getByText(/Automatic paused.*Reviewing/)).toBeVisible();
	await page.evaluate(async () => {
		window.completeSample();
		await new Promise(requestAnimationFrame);
	});
	await expect(panel.getByText(/Automatic paused.*Reviewing/)).toBeVisible();
	await page.evaluate(() => {
		window.auto.running = false;
		window.auto.held = true;
	});
	await expect(button("Resolve…")).toBeVisible();
	await expect(button("Generate entry…")).toBeDisabled();
	await confirmAuto("Resolve…", /paused.*charged/);
	await expect(button("Resume…")).toBeVisible();

	await confirmAuto("Resume…", /5 new completed turns/);
	await page.evaluate(() => {
		const original = window.pages.journalNow;
		window.pages.journalNow = () =>
			new Promise((resolve) => {
				window.auto.running = window.auto.held = true;
				window.finishReview = () => {
					window.pages.journalNow = original;
					window.auto.running = window.auto.held = false;
					resolve({ outcome: "quiet" });
				};
			});
	});
	await confirmAuto("Generate entry…", /Codex/);
	await expect(button("Generating…")).toBeDisabled();
	await click("Pause");
	await expect(panel.getByText(/Automatic paused.*Reviewing/)).toBeVisible();
	await expect(button("Resolve…")).toHaveCount(0);
	await page.evaluate(() => window.finishReview());
	await expect(panel.getByText("Reviewed without a new entry.")).toBeVisible();
	await expect(button("Resume…")).toBeVisible();

	await click("Turns 2–4");
	await expect(panel.locator(".turn:visible small")).toHaveText([
		"Turn 2 · completed",
		"Turn 3 · completed",
		"Turn 4 · completed",
	]);
	assert.deepEqual(await calls(), [["a", 4]]);
	await shot("source");
	await back();
	await expect(button("Turns 2–4")).toBeFocused();
	await click("Turn 1");
	await expect(page.getByText(/Exact source unavailable/)).toBeVisible();
	await shot("unavailable");
	await page.evaluate(() => {
		window.original = window.pages.journalSource;
		window.pages.journalSource = async () => ({
			turns: (await window.original("a", 4)).turns.slice(0, 1),
		});
	});
	await click("Retry");
	await expect(page.getByText(/Exact source unavailable/)).toBeVisible();
	await page.evaluate(() => {
		window.pages.journalSource = async () => ({
			turns: [{ id: "1", messages: [], status: "completed" }],
		});
	});
	await click("Retry");
	await expect(panel.locator(".turn:visible small")).toHaveText(
		"Turn 1 · completed",
	);
	await back();
	await page.setViewportSize({ width: 1260, height: 360 });
	await expect(button("Turn 1")).toBeFocused();
	await expect(button("Turn 1")).toBeInViewport({ ratio: 1 });
	await button("Refresh").focus();
	await page.setViewportSize({ width: 1260, height: 840 });
	await page.evaluate(
		() =>
			new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			),
	);
	await expect(button("Refresh")).toBeFocused();
	await click("Chat");
	await expect(draft).toHaveValue("Keep this draft");
	await page.evaluate(() => {
		window.fail = true;
	});
	await click("Journal");
	await expect(page.getByText(/Journal unavailable/)).toBeVisible();
	await page.evaluate(() => {
		window.fail = false;
		window.saved = window.entries;
		window.entries = [{ ...window.entries[0], body: null }];
	});
	await click("Refresh");
	await expect(page.getByText(/No bookkeeping entries yet/)).toBeVisible();
	const generate = async (accept = true) => {
		if (!(await button("Generate entry…").isVisible()))
			await click("Journal options");
		const dialog = page.waitForEvent("dialog");
		const action = click("Generate entry…");
		const prompt = await dialog;
		assert.match(
			prompt.message(),
			/Codex.*read-only excerpt.*completed turns.*since the last published entry.*from the start.*already reviewed without an entry.*no actions.*usage/,
		);
		if (accept) await prompt.accept();
		else await prompt.dismiss();
		await action;
	};
	await expect(page.getByText("Reviewed through turn 1")).toBeVisible();
	await generate(false);
	assert.equal((await calls()).includes("a"), false);
	await page.evaluate(() => {
		window.result = "published";
		window.entries = window.saved;
	});
	await generate();
	await expect(button("Turns 2–4")).toBeVisible();
	await expect(page.getByText("New entry published.")).toBeVisible();
	for (const [result, notice] of [
		["quiet", "Reviewed without a new entry."],
		["current", "No new completed turns to review."],
		["tooLarge", "Nothing sent. The excerpt exceeds the journal input limit."],
		["incomplete", "Nothing sent. The journal can’t skip incomplete turns."],
		["published", "New entry published."],
	]) {
		await page.evaluate((result) => {
			window.result = result;
			window.fail = result === "published";
		}, result);
		await generate();
		await expect(page.getByText(notice)).toBeVisible();
		if (result === "tooLarge" || result === "incomplete") {
			await expect(panel.getByRole("alert")).toHaveText(notice);
			await shot(result);
		}
		if (result === "quiet") {
			await page.evaluate(() => {
				window.entries = [
					...window.entries,
					{
						...window.entries.at(-1),
						from: 7,
						to: 8,
						body: "Automatic publication",
					},
				];
			});
			await expect(page.getByText("Automatic publication")).toBeVisible();
			await expect(page.getByText(notice)).toBeHidden();
		}
	}
	await expect(page.getByText(/Showing earlier entries/)).toBeVisible();
	await page.evaluate(() => {
		window.fail = false;
		window.entries = window.saved;
		window.pages.journalNow = (id) =>
			new Promise((_, reject) => {
				window.calls.push(id);
				window.reject = reject;
			});
	});
	await click("Refresh");
	await expect(button("Turns 2–4")).toBeVisible();
	await generate();
	await click("Chat");
	await click("Journal");
	await click("Journal options");
	await expect(button("Generating…")).toBeDisabled();
	await open(2);
	await click("Journal");
	await page.evaluate(() => window.reject(Error()));
	await expect(page.getByText("No turns reviewed yet")).toBeVisible();
	await open(1);
	await click("Journal");
	await expect(page.getByText(/couldn’t be confirmed/)).toBeVisible();
	await page.setViewportSize({ width: 560, height: 360 });
	await shot("uncertain");
	await expect(panel.getByRole("alert")).toBeInViewport({ ratio: 1 });
	await page.setViewportSize({ width: 1260, height: 840 });
	assert.deepEqual(
		(await calls()).filter((c) => typeof c === "string"),
		["a", "a", "a", "a", "a", "a", "a"],
	);
	await page.evaluate(() => {
		window.entries = Array.from({ length: 7 }, (_, i) => ({
			...window.entries[0],
			from: i,
			to: i + 1,
			firstTurnId: String(i + 1),
			lastTurnId: String(i + 1),
			body: "long".repeat(50),
		}));
		window.pages.journalSource = () =>
			new Promise((resolve) => {
				window.release = resolve;
			});
	});
	await click("Refresh");
	await click("Turn 1");
	await page.setViewportSize({ width: 560, height: 360 });
	await back();
	await expect(button("Turn 1")).toBeFocused();
	await expect(button("Turn 1")).toBeInViewport({ ratio: 1 });
	await page.setViewportSize({ width: 560, height: 460 });
	await button("Turn 1").focus();
	await shot("compact");
	const timeline = panel.locator(".timeline");
	const position = () => timeline.evaluate((el) => el.scrollTop);
	const y = await position();
	assert.ok(
		y > 0 &&
			(await timeline.evaluate((el) => el.scrollWidth <= el.clientWidth)),
	);
	await page.keyboard.press("Enter");
	await expect(button("Back to journal")).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(button("Turn 1")).toBeFocused();
	assert.equal(await position(), y);
	await page.evaluate(() => {
		window.pages.journalSource = window.original;
	});
	await click("Turn 2");
	await expect(page.getByText(/Exact source unavailable/)).toBeVisible();
	await page.evaluate(async () => {
		window.release({ turns: [{ id: "1", messages: [], status: "late" }] });
		await new Promise(requestAnimationFrame);
	});
	await expect(page.getByText(/Exact source unavailable/)).toBeVisible();
	await back();
	await page.evaluate(() => {
		window.pages.talk = () =>
			new Promise((resolve) => {
				const page = {
					turns: Array.from({ length: 30 }, (_, i) => ({
						id: String(i),
						items: [
							{
								id: "a",
								kind: "message",
								from: "agent",
								atMs: null,
								parts: [{ kind: "text", text: `Update ${i}` }],
							},
						],
					})),
					users: [],
					before: null,
					running: null,
					revision: null,
				};
				window.finish = () => {
					window.pages.talk = async () => page;
					resolve(page);
				};
			});
	});
	await click("Chat");
	await page.waitForFunction(() => !!window.finish);
	await click("Journal");
	await page.evaluate(() => window.finish());
	await expect(panel.locator(".read-entry")).not.toHaveCount(30);
	await click("Chat");
	await expect(panel.locator(".read-entry")).toHaveCount(30);
	await expect(panel.locator(".read-entry").last()).toBeInViewport();
	await expect(draft).toHaveValue("Keep this draft");
	await page.evaluate(() => {
		window.entries = window.saved;
		window.pages.journalSource = window.original;
		window.calls = [];
	});
	await click("Journal");
	const entry = panel
		.locator(".journal-entry")
		.filter({ hasText: "Both tabs submitted" });
	await entry.getByText("Link pages…").click();
	const dialog = page.getByRole("dialog");
	await page.screenshot({ path: `${dir}/picker.png` });
	const check = (n) => dialog.getByRole("checkbox", { name: `#${n} Overview` });
	// A refusal before commit must stay attached to this entry until the
	// authoritative read settles, even if the user tries to leave twice.
	await page.evaluate(() => {
		const { journalLinks, setJournalLink } = window.pages;
		window.pages.setJournalLink = () =>
			new Promise((_, reject) => {
				window.refuse = () => {
					window.pages.setJournalLink = setJournalLink;
					reject(Error());
				};
			});
		window.pages.journalLinks = (...args) =>
			new Promise((resolve) => {
				window.resume = () => {
					window.pages.journalLinks = journalLinks;
					resolve(journalLinks(...args));
				};
			});
	});
	await check(2).click();
	for (const phase of ["Saving…", "Reading links…"]) {
		await expect(dialog).toContainText(phase);
		await expect(button("Done")).toBeDisabled();
		await page.keyboard.press("Escape");
		await expect(dialog).toBeVisible();
		if (phase === "Saving…") await page.evaluate(() => window.refuse());
	}
	await page.evaluate(() => window.resume());
	await expect(dialog.getByRole("alert")).toContainText("unconfirmed");
	await expect(check(2)).not.toBeChecked();
	await click("Done");
	await panel
		.locator(".journal-entry")
		.first()
		.getByText("Link pages…")
		.click();
	await expect(dialog.getByRole("alert")).toHaveCount(0);
	await click("Done");
	await entry.getByText("Link pages…").click();
	await check(2).check();
	await expect(check(2)).toBeChecked();
	await page.evaluate(() => {
		window.loseReceipt = true;
	});
	await check(3).check();
	await expect(dialog.getByRole("alert")).toContainText("unconfirmed");
	await expect(check(3)).toBeChecked();
	await page.evaluate(() => {
		window.loseReceipt = false;
	});
	await click("Done");
	await expect(entry.getByText("Pages · 2")).toBeVisible();
	await page.locator("#page-2").click();
	await click("Journal links · 1");
	await expect(dialog).toContainText("#1 Two-tab refresh");
	await expect(dialog).toContainText("Both tabs submitted");
	await page.setViewportSize({ width: 560, height: 360 });
	await page.screenshot({ path: `${dir}/linked.png` });
	await click("Turns 2–4");
	await expect(dialog.locator(".turn small")).toHaveText([
		"Turn 2 · completed",
		"Turn 3 · completed",
		"Turn 4 · completed",
	]);
	await page.screenshot({ path: `${dir}/linked-source.png` });
	await back();
	await click("Unlink");
	await expect(dialog).toContainText("No linked entries");
	await click("Done");
	await expect(button("Journal links · 1")).toHaveCount(0);
	await page.locator("#page-3").click();
	await click("Journal links · 1");
	await page.evaluate(() => {
		window.pages.journalSource = () =>
			new Promise((resolve) => {
				window.delayed = resolve;
			});
	});
	await click("Turns 2–4");
	await expect(dialog).toContainText("Reading source");
	await click("Done");
	await page.locator("#page-2").click();
	await page.evaluate(async () => {
		window.delayed({ turns: (await window.original("a", 4)).turns });
		await new Promise(requestAnimationFrame);
	});
	await expect(page.locator("#page-2")).toHaveAttribute("aria-current", "page");
	await expect(dialog).toHaveCount(0);
	await page.locator("#page-3").click();
	await click("Journal links · 1");
	await page.evaluate(() => {
		window.pages.journalSource = async () => {
			throw Error();
		};
	});
	await click("Turns 2–4");
	await expect(dialog).toContainText("Exact source unavailable");
	assert.deepEqual(await calls(), [
		["a", 4],
		["a", 4],
	]);
	assert.deepEqual(errors, []);
});

test("Chat follows one turn, preserves its anchor and ignores an old stream", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1440, height: 620 },
		fixture,
	);
	await page.evaluate(() => {
		const w = window;
		w.feed = [];
		w.subscriptions = [];
		w.messages = 24;
		w.pages.snapshot = async () => undefined;
		w.cursors = new Set();
		w.failed = true;
		w.pages.onTalk = (listen) => {
			w.listener = listen;
			return () => {
				w.listener = undefined;
			};
		};
		w.pages.talk = async (_rig, r) => {
			w.feed.push(r);
			if (r.kind === "follow") {
				w.subscriptions.push(r);
				return true;
			}
			const end = r.before === null ? w.messages : Number(r.before);
			if (r.before && w.failed) {
				w.failed = false;
				return;
			}
			if (r.before && !w.cursors.has(r.before)) return;
			if (w.delay && r.before)
				await new Promise((resolve) => {
					w.release = resolve;
				});
			const from = Math.max(-12, end - 12);
			w.cursors.add(String(from));
			const turns = Array.from({ length: end - from }, (_, i) => ({
				id: String(i + from),
				items: [
					{
						kind: "message",
						id: "a",
						from: "agent",
						atMs: null,
						parts: [
							{
								kind: "text",
								text: `Station ${i + from} on the north bank. The ferry stops here at noon.`,
							},
						],
					},
					...(w.complete && i + from === 23
						? [
								{
									kind: "message",
									id: "live",
									from: "agent",
									atMs: null,
									parts: [{ kind: "text", text: "First landing" }],
								},
							]
						: []),
				],
			}));
			return {
				turns,
				users: [],
				before: from > -12 ? String(from) : null,
				revision: "1",
				running: "23",
			};
		};
		w.emit = (event) =>
			w.listener({ view: w.subscriptions.at(-1).view, ...event });
	});
	const button = (name) => page.getByRole("button", { name, exact: true });
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	const log = page.locator(".read-log");
	await expect
		.poll(() => page.evaluate(() => window.subscriptions.length))
		.toBe(1);
	await page.evaluate(() => window.emit({ item: "live", delta: "First " }));
	await expect(log.locator('[data-writing="true"]')).toHaveText("First");
	await page.evaluate(() => {
		window.emit({ item: "live", delta: "landing" });
		window.complete = true;
		window.emit({ refresh: true });
	});
	await expect(log.locator('[data-writing="true"]')).toHaveCount(0);
	await expect(log.getByText("First landing")).toHaveCount(1);
	await log.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect(page.locator(".chat-error")).toContainText(
		"Showing earlier history",
	);
	const anchor = log.getByText(/^Station 12 /);
	const top = async () =>
		anchor.evaluate((el) => el.getBoundingClientRect().top);
	await page.evaluate(() => {
		window.delay = true;
	});
	await button("Load earlier messages").click();
	await page.waitForFunction(() => !!window.release);
	// Release the delayed page after the browser has delivered the scroll.
	await log.evaluate(
		(el) =>
			new Promise((resolve) => {
				el.addEventListener("scroll", () => resolve(), { once: true });
				el.scrollTop = 175;
			}),
	);
	const y = await top();
	await page.evaluate(() => {
		window.delay = false;
		window.release();
	});
	await expect(log.getByText(/^Station 0 /)).toHaveCount(1);
	assert.ok(Math.abs((await top()) - y) < 1);
	await page.evaluate(() => {
		window.messages += 13;
		window.emit({ refresh: true });
	});
	await expect(log.getByText(/^Station 36 /)).toHaveCount(1);
	await expect(log.getByText(/^Station /)).toHaveCount(37);
	assert.ok(Math.abs((await top()) - y) < 1);
	assert.equal(await page.evaluate(() => window.subscriptions.length), 1);
	await log.evaluate((el) => {
		el.scrollTop -= 175;
	});
	await button("Open in middle").click();
	await expect(page.locator('.chat[data-middle="true"]')).toBeVisible();
	await expect(anchor).toBeInViewport();
	await button("Back").click();
	await expect(anchor).toBeInViewport();
	assert.equal(await page.evaluate(() => window.subscriptions.length), 1);
	await page.evaluate(() => window.connection(false));
	await expect(page.locator(".chat-error")).toBeVisible();
	await page.evaluate(() => {
		window.cursors.clear();
		window.connection(true);
	});
	await expect(page.locator(".chat-error")).toHaveCount(0);
	await button("Load earlier messages").click();
	await expect(log.getByText(/^Station -12 /)).toHaveCount(1);
	await button("Journal").click();
	await expect
		.poll(() => page.evaluate(() => window.subscriptions.at(-1).turn))
		.toBeNull();
	await button("Chat").click();
	await expect(log).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => window.subscriptions.length))
		.toBe(2);
	await page.evaluate(() =>
		window.listener({
			view: window.subscriptions[0].view,
			item: "x",
			delta: "stale word",
		}),
	);
	await expect(log).not.toContainText("stale word");
	await log.getByText(/^Station 12 /).scrollIntoViewIfNeeded();
	await expect(anchor).toBeInViewport();
	await button("Open in middle").click();
	await expect(page.locator('.chat[data-middle="true"]')).toBeVisible();
	await button("Back").click();
	await expect(anchor).toBeInViewport();
	await button("Close conversation").click();
	await expect
		.poll(() => page.evaluate(() => window.subscriptions.at(-1).turn))
		.toBeNull();
	assert.deepEqual(errors, []);
});

test("Chat keeps its header size and labels only commands and wakes", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1260, height: 710 },
		fixture,
	);
	await page.evaluate(() => {
		const users = ["Window", "Command", "Wake", undefined].map((source, i) => ({
			source,
			turn: "a",
			item: String(i),
			texts: ["Hello"],
			client: null,
		}));
		window.pages.talk = async () => ({
			users,
			turns: [
				{
					id: "a",
					items: users.map((u) => ({
						kind: "message",
						id: u.item,
						from: "user",
						atMs: null,
						parts: [{ kind: "text", text: "Hello" }],
					})),
				},
			],
			before: null,
			revision: null,
			running: null,
		});
	});
	await page.getByRole("button", { name: "All conversations" }).click();
	await page.locator(".session-open").first().click();
	const dir = mkdtempSync(resolve("artifacts/chat-head-"));
	console.log(dir);
	for (const [width, height] of [
		[1440, 1000],
		[1120, 760],
		[760, 480],
	]) {
		await page.setViewportSize({ width, height });
		await page.screenshot({ path: `${dir}/${width}.png` });
		const gaps = await page.locator(".chat-bar").evaluate((el) => {
			const rect = el.getBoundingClientRect();
			const badge = el.querySelector(".db-badge").getBoundingClientRect();
			return [badge.top - rect.top, rect.bottom - badge.bottom];
		});
		assert.ok(
			gaps.every((x) => x >= 10),
			String(gaps),
		);
	}
	const entries = page.locator(".read-entry");
	await expect(entries).toHaveText([
		"Hello",
		"From a commandHello",
		"Woken by RigHello",
		"Hello",
	]);
	assert.deepEqual(errors, []);
});

test("Chat samples completed messages only when its feed is unavailable", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1260, height: 710 },
		fixture,
	);
	await page.evaluate(() => {
		const read = window.pages.talk;
		window.pages.onTalk = (listen) => {
			window.news = listen;
			return () => {};
		};
		window.joins = [];
		window.reads = 0;
		window.running = "8";
		window.pages.talk = async (_id, request) => {
			if (request.kind === "follow") {
				if (request.turn) window.joins.push(request);
				return request.turn === "8";
			}
			window.reads++;
			return { ...(await read()), running: window.running };
		};
	});
	await page.getByRole("button", { name: "All conversations" }).click();
	await page.locator(".session-open").first().click();
	await expect(page.getByText("Answer 8")).toBeVisible();
	const reads = () => page.evaluate(() => window.reads);
	const initial = await reads();
	await page.evaluate(() => new Promise((done) => setTimeout(done, 1250)));
	assert.equal(await reads(), initial);
	await page.evaluate(() =>
		window.news({ view: window.joins[0].view, end: true }),
	);
	await expect.poll(reads).toBeGreaterThan(initial + 1);
	await page.evaluate(() => {
		window.running = "9";
	});
	await expect.poll(() => page.evaluate(() => window.joins.length)).toBe(2);
	const refused = await reads();
	await expect.poll(reads).toBeGreaterThan(refused);
	assert.deepEqual(await page.evaluate(() => window.joins.map((j) => j.turn)), [
		"8",
		"9",
	]);
	assert.deepEqual(errors, []);
});

test("Here now unfolds one row in place and keeps its neighbours available", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1120, height: 760 },
		fixture,
	);
	await page.locator("#page-1").click();
	const list = page.locator(".here"),
		items = list.locator(".conversation-item"),
		heads = list.locator(".session-open");
	await expect(items).toHaveCount(2);
	const box = await page.locator(".editor").boundingBox();
	await heads.first().click();
	await expect(items.first().locator(".chat")).toBeVisible();
	await expect(list.locator(".chat-bar")).toHaveCount(1);
	await expect(list.getByText("Two-tab refresh", { exact: true })).toHaveCount(
		2,
	);
	await heads.last().click();
	await expect(items.last().locator(".chat")).toBeVisible();
	await expect(items.first().locator(".chat")).toHaveCount(0);
	await expect(heads.last()).toBeInViewport({ ratio: 1 });
	await heads.last().press("Enter");
	await expect(list.locator(".chat")).toHaveCount(0);
	await heads.first().dblclick();
	await expect(page.locator('.chat[data-middle="true"]')).toBeVisible();
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(
		items.first().locator('.chat[data-middle="false"]'),
	).toBeVisible();
	await heads.first().click();
	await expect(list.locator(".chat")).toHaveCount(0);
	assert.deepEqual(await page.locator(".editor").boundingBox(), box);
	assert.deepEqual(errors, []);
});

test("double click follows the lower row even when unfolding scrolls it", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1120, height: 760 },
		fixture,
		{ extra: 22 },
	);
	await page.locator("#page-1").click();
	const row = page.locator(".conversation-item").nth(10);
	const head = row.locator(".session-open");
	await expect(head).toBeInViewport({ ratio: 1 });
	const { x, y, height } = await head.boundingBox();
	await page.mouse.dblclick(x + 35, y + height / 2, { delay: 60 });
	await expect(page.locator('.chat[data-middle="true"]')).toContainText(
		"Codex #11",
	);
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(row.locator('.chat[data-middle="false"]')).toBeVisible();
	await expect(head).toBeInViewport({ ratio: 1 });
	assert.deepEqual(errors, []);
});

for (const recovered of [true, false])
	test(`Journal waits for the next Talk reply after an outage (recovered ${recovered})`, async (t) => {
		const { page, errors } = await openRenderer(
			t,
			{ width: 1260, height: 725 },
			fixture,
		);
		await page.evaluate(() => {
			const read = window.pages.talk;
			window.pages.talk = async () => undefined;
			window.hold = () => {
				window.pages.talk = async (_id, request) => {
					if (request.before === "older") return read();
					const latest = await read();
					latest.turns = [{ id: "9", items: [] }];
					latest.users = [];
					latest.before = "older";
					return new Promise((resolve) => {
						window.release = (ok) => resolve(ok ? latest : undefined);
					});
				};
			};
			window.pages.seeHistory = async () => [
				{
					history: "1",
					at: 1798000000,
					actor: "You",
					event: "Done",
					turn: "8",
				},
			];
		});
		const button = (name) => page.getByRole("button", { name, exact: true });
		await button("All conversations").click();
		await page.locator(".session-open").first().click();
		await expect(
			page.getByText("History unavailable", { exact: true }),
		).toBeVisible();
		await button("Journal").click();
		await page.evaluate(() => window.hold());
		await button("Done by you").click();
		await page.waitForFunction(() => window.release !== undefined);
		await expect(page.getByText(/Finding this turn/)).toBeVisible();
		await page.evaluate((ok) => window.release(ok), recovered);
		if (recovered) {
			await expect(page.locator(".read-entry:focus")).toContainText("Answer 8");
			await expect(page.locator(".read-entry:focus")).toBeInViewport();
			await expect(page.getByText(/This turn is unavailable/)).toHaveCount(0);
		} else
			await expect(page.getByText(/This turn is unavailable/)).toBeVisible();
		assert.deepEqual(errors, []);
	});
