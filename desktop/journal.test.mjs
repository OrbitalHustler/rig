import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { openRenderer } from "./renderer-fixture.mjs";

function fixture({
	restored,
	sidebar,
	homes,
	unnamed,
	teams,
	reported,
	inside,
	dashboard,
	extra = 0,
	reader,
	large,
}) {
	if (reader)
		dashboard.reader = {
			enabled: true,
			calls: 0,
			delivered: 0,
			unknown: 0,
			input: 0,
			output: 0,
			cached: 0,
			lines: {},
		};
	const rows = [
		"a",
		"b",
		...Array.from({ length: extra }, (_, i) => String(i)),
	].map((key, i) => ({
		key,
		nodes: [1],
		number: i + 1,
		name: reader
			? ["Prototype assembly", "Measure the frame"][i]
			: "Two-tab refresh",
		provider: "codex",
		cwd: "/example",
		bound: true,
	}));
	const pages = [
		{
			id: 1,
			parent: null,
			title: reader ? "Cabinet workshop" : "Authentication",
			body: reader
				? "Check the hinges before painting."
				: "Check token rotation.",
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
		nodeDraft: async () => {},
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
			rows: inside ? [...rows] : rows,
			tree: {
				pages: pages.map((p) => ({ ...p, revision: 1 })),
				treeVersion: 0,
				undo: null,
			},
			layout: large ? JSON.parse(localStorage.layout ?? "null") : null,
		}),
		dashboard: async () => dashboard,
		onDashboard: (listener) => {
			window.publish = () =>
				window.dispatchEvent(new Event("dashboardChanged"));
			window.board = dashboard;
			window.addEventListener("dashboardChanged", listener);
			return () => window.removeEventListener("dashboardChanged", listener);
		},
		summaries: async (enabled) => {
			dashboard.reader.enabled = enabled;
			window.publish();
			return "applied";
		},
		seeHistory: async () => [],
		onChange(listener) {
			window.refreshList = (sequence = 1) => listener(sequence);
		},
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
				...(reader
					? [
							{
								id: "7",
								items: [
									{
										id: "paint",
										kind: "message",
										from: "agent",
										atMs: null,
										parts: [
											{ kind: "text", text: "Please send the paint code." },
										],
									},
								],
							},
							{
								id: "between",
								items: [
									{
										id: "tasks",
										kind: "message",
										from: "agent",
										atMs: null,
										parts: [
											{
												kind: "text",
												text: Array.from(
													{ length: 32 },
													(_, i) => `Panel ${i + 1} checked.`,
												).join("\n\n"),
											},
										],
									},
								],
							},
						]
					: []),
				{
					id: "8",
					items: [
						{
							id: "q",
							kind: "message",
							from: "user",
							atMs: null,
							parts: [
								{
									kind: "text",
									text: reader ? "What can we finish today?" : "Question 8",
								},
							],
						},
						{
							id: "a",
							kind: "message",
							from: "agent",
							atMs: null,
							parts: [
								{
									kind: "text",
									text: reader
										? "The hinges are in. I’ll wait for the colour."
										: "Answer 8",
								},
							],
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
	if (homes) {
		pages[0].title = "Claude support";
		pages[0].body =
			"Send a message to Claude from the node editor. Keep replies and drafts together.";
		Object.assign(rows[0], {
			home: 1,
			main: true,
			name: "Claude integration",
			beginning: 1,
		});
		Object.assign(rows[1], { home: 1, name: "Protocol investigation" });
		Object.assign(rows[2], { home: 2, name: "Architect" });
		pages[1].title = "Architecture";
		let sequence = 0;
		let lockedTitles = [];
		window.pages.snapshot = async () => ({
			...(await window.pages.list()),
			rows: structuredClone(rows),
			sequence,
			lockedTitles,
			proposals: { 1: ["Claude conversations in Rig"] },
		});
		window.pages.organize = async (change) => {
			if (change.action === "choose")
				for (const r of rows) r.main = r.key === change.rig;
			if (change.action === "lockNode")
				lockedTitles = change.locked ? [change.node] : [];
			window.refreshList(++sequence);
			return true;
		};
		window.pages.suggestTitles = async (request) => {
			window.lastNames = request;
			return [
				"Claude chat support",
				"Claude in the editor",
				"Conversations with Claude",
			];
		};
	}
	if (teams) {
		pages[0].title = "Live pages";
		pages[0].body = "Check the page sequence and migration tests.";
		const talk = window.pages.talk;
		window.pages.talk = async (id, request) => {
			const log = await talk(id, request);
			const [question, answer] = log.turns.at(-1).items;
			question.parts[0].text = "Can we verify the saved drafts?";
			answer.parts[0].text =
				id === "a"
					? "I’ll check the page sequence first."
					: "I’m checking the migration on a copy.";
			return log;
		};

		const names = [
			"Rig pilot",
			"Live page sequence",
			"Migration tests",
			"Editor drafts",
		];
		dashboard.rows = rows.map((row, i) => {
			const id = String(row.number);
			const parent =
				i > 3 ? rows[1] : i === 1 || i === 2 ? rows[i - 1] : undefined;
			row.name = names[i] ?? `Review ${id}`;
			row.nodes = i === 2 ? [2] : i === 0 ? [1, 2] : [1];
			row.pilot = parent?.key;
			return {
				id,
				name: row.name,
				pilot: parent && String(parent.number),
				turn: "current",
				agent: "codex",
				section: i === 2 ? "Your turn" : "Working",
				activity: i === 2 ? "Waiting" : "Working",
				reason: i === 2 ? "Asks permission" : "Working",
				questions: 0,
				watches: [],
				nodes: [],
				mail: [],
				watch: "current",
				action: null,
				since: null,
				line: {
					kind: "task",
					text:
						[
							"Reviewing the page sequence corrections",
							"Applying the approved corrections",
							"Run the migration checks",
							"Checking saved text",
						][i] ?? "Reviewing the changes",
				},
			};
		});
		dashboard.checkedIds = dashboard.rows.map((r) => r.id);
		if (reported)
			for (const row of dashboard.rows.slice(2)) {
				Object.assign(row, {
					pilot: "1",
					section: "Member",
					activity: "Finished",
					reason: "Finished",
				});
				rows[Number(row.id) - 1].nodes = [1];
			}
		if (unnamed)
			for (const i of [2, 3]) {
				rows[i].name = null;
				rows[i].pilot = rows[1].key;
				Object.assign(dashboard.rows[i], {
					...dashboard.rows[2],
					id: String(i + 1),
					name: `Codex #${i + 1}`,
					since: Date.now() / 1000 - 300,
				});
			}
		window.move = (sequence, index, pilot) => {
			dashboard.rows[index].pilot = pilot;
			window.publish();
			window.pages.snapshot = async () => ({
				...(await window.pages.list()),
				sequence,
			});
			window.refreshList(sequence);
		};
		const act = window.pages.act;
		window.pages.act = async (id, r) => {
			const reply = await act(id, r);
			if (id === rows[2].key || (unnamed && id === rows[3].key)) {
				reply.snapshot.permission = true;
				if (r.kind === "inspect")
					reply.snapshot.requests = [
						{
							kind: "command",
							key: "migration",
							command: "cargo test",
							cwd: "/example",
							accept: true,
						},
					];
			}
			if (r.kind === "answer") window.answer = { id, ...r };
			return reply;
		};
		window.pages.workLink = () =>
			new Promise((_, reject) => {
				window.loseLink = () => reject(Error());
			});
	}
	if (sidebar) {
		pages[0].title = "Studio";
		Object.assign(pages[1], { title: "Sidebar design", parent: 1 });
		pages[2].title = "Empty root";
		const now = Math.floor(Date.now() / 1000);
		const names = [
			"Old title",
			"Keyboard shortcuts",
			"Migration tests",
			"Approve build",
			"Release notes",
			"Layout review",
			"Fresh result",
			"Old result",
			"Quiet worker",
		];
		rows.forEach((r, i) => {
			const home = i === 4 || i === 5 ? 1 : 2;
			Object.assign(r, {
				name: names[i],
				nodes: i === 5 ? [2] : [home],
				home,
				main: i === 0,
				pilot: [2, 5, 8].includes(i) ? "a" : undefined,
			});
			Object.assign(dashboard.rows[i], {
				name: r.name,
				pilot: r.pilot ? "1" : undefined,
				since: now - 60 * (i === 3 ? 1 : i + 2),
			});
		});
		Object.assign(dashboard.rows[3], {
			activity: "Interrupted",
			section: "Interrupted",
			reason: "Cut off",
		});
		Object.assign(dashboard.rows[8], {
			activity: "Finished",
			section: "Member",
			reason: "Finished",
		});
		dashboard.settled = { 7: now - 600, 8: now - 10801 };
		dashboard.rows.splice(6, 2);
		const view = { tabs: [], selected: "dashboard", collapsed: [] };
		const spaces = ["Studio only", "Both roots", "Design only"].map(
			(name, i) => ({
				choice: {
					id: name,
					name,
					roots: [["1"], ["1", "3"], ["2"]][i],
					chats: [],
					pins: [],
				},
				view,
			}),
		);
		const list = window.pages.list;
		window.pages.list = async () => ({
			...(await list()),
			layout: { ...view, spaces, ...restored },
		});
	}
	if (inside) {
		window.pages.models = async () => ({
			models: [{ id: "test", name: "Test model", efforts: ["high"] }],
		});
		pages[0].title = "Coastal walks";
		pages[0].body =
			"## North shore\n\nAllow an hour for the crossing. Leave time for the walk up to the lighthouse.\n\n## Winter edition\n\n- [x] Check the coastal path\n- [ ] Confirm the last ferry\n- [ ] Update the map\n\nThe old harbour path is closed after heavy rain.";
		rows.length = 1;
		Object.assign(rows[0], { number: 41, name: "Earlier survey" });
		dashboard.lastTurns = { 41: { at: 1 } };
		dashboard.settled = { 41: null };
		dashboard.checkedIds = ["41"];
		window.pages.snapshot = window.pages.list;
		window.pages.organize = async ({ rig, node }) => {
			rows.push({
				key: rig,
				number: 102,
				home: node,
				main: true,
				ready: node,
				bound: false,
				provider: "codex",
				name: pages[0].title,
				nodes: [],
				cwd: "",
			});
			return true;
		};
		window.writes = 0;
		window.pages.conversation = async (request) => {
			if (request.action === "write") {
				window.writes++;
				rows.pop();
				const now = Math.floor(Date.now() / 1000);
				for (const [number, name, activity, line] of [
					[
						102,
						request.text,
						"Working",
						"I’m checking the timetable for Friday.",
					],
					[
						103,
						"Tide tables",
						"Working",
						"Compare the crossing times with low tide.",
					],
					[104, "Path notes", "Asleep", "Waiting for the survey."],
					[105, "Ferry fares", "Done"],
					[106, "Island guide", "Working", "Check the harbour map."],
					[107, "Harbour map", "Done"],
				]) {
					const id = String(number);
					const key = number === 102 ? request.key : id;
					const pilot =
						number === 103 || number === 106 ? request.key : undefined;
					const doneAt =
						activity === "Done"
							? now - (number === 105 ? 3600 : 3 * 86400)
							: undefined;
					const moved = number === 106;
					if (doneAt) dashboard.settled[String(number)] = doneAt;
					rows.push({
						...rows[0],
						number,
						key,
						name,
						firstWords: number === 102,
						beginning: number === 102 ? 1 : undefined,
						pilot,
						nodes: moved ? [2] : [1],
						stretches: [{ node: 1, ended: moved ? Date.now() : null }],
					});
					dashboard.checkedIds.push(id);
					if (line || number === 105)
						dashboard.rows.push({
							id,
							name,
							turn: null,
							section: doneAt ? "Done recently" : activity,
							activity,
							reason: activity,
							nodes: [],
							agent: "codex",
							questions: 0,
							mail: [],
							watches: [],
							watch: "current",
							since: now - (doneAt ? 4 * 86400 : 360),
							action: null,
							pilot: pilot ? "102" : undefined,
							line: line ? { kind: "reply", text: line } : undefined,
						});
				}
				dashboard.total = dashboard.checked = dashboard.checkedIds.length;
				window.publish();
				throw Error("Lost reply");
			}
			return { rows: [...rows] };
		};
		const talk = window.pages.talk;
		window.pages.talk = async () => {
			const log = await talk();
			const [question, answer] = log.turns[0].items;
			question.parts[0].text = "Check the winter ferry timetable";
			answer.parts[0].text = "I’m checking the timetable for Friday.";
			return log;
		};
	}

	if (large) {
		const w = window;
		w.calls = [];
		w.total = 8000;
		w.pages.remember = async (layout) => {
			localStorage.layout = JSON.stringify(layout);
		};
		w.pages.onTalk = (listen) => {
			w.emit = listen;
			return () => {};
		};
		w.pages.talk = async (_, r) => {
			if (r.kind === "transfers") return [];
			if (r.kind === "background") return null;
			if (r.kind === "follow") {
				w.view = r.view;
				return true;
			}
			if (r.kind === "detail") return [{ kind: "text", text: "Sample output" }];
			const pending = {
				turn: "12",
				item: "4000",
				client: "receipt",
				texts: ["Arrived"],
				pending: true,
				provisional: true,
			};
			if (r.kind === "receipts")
				return w.confirmed
					? [
							{
								...pending,
								pending: false,
								provisional: false,
								cards: {
									messages: [],
									reports: [],
									paused: false,
									reason: "Letter received",
								},
							},
						]
					: [];
			const n = Number(r.item ?? r.before);
			const half = large === "short" ? 11 : 24;
			const from = r.around
				? Math.max(0, n - half)
				: r.before
					? Math.max(0, n - (large === "short" ? 12 : 48))
					: r.after
						? n + 1
						: w.total - 48;
			const end = r.around
				? Math.max(0, n - half) + half * 2 + 1
				: r.before
					? n
					: Math.min(w.total, from + 48);
			w.calls.push({ ...r, count: end - from });
			if (w.hold || (w.holdEarlier && r.before))
				await new Promise((resolve) => {
					w.resume = resolve;
				});
			const items = Array.from({ length: end - from }, (_, i) =>
				(typeof large === "number" && from + i >= w.total - large) ||
				(large === "filter" && from + i < 90) ||
				large === "steps" ||
				(large === "mixed" &&
					from + i !== 4000 &&
					Math.abs(from + i - 4000) <= 30)
					? {
							kind: "step",
							action:
								large === "steps" && [7951, 7952].includes(from + i)
									? "read"
									: "command",
							label: `command ${from + i}`,
							state:
								large === "filter" && [4, 70].includes(from + i)
									? "failed"
									: "completed",
							id: String(from + i),
						}
					: {
							kind: "message",
							id: String(from + i),
							from: "agent",
							atMs: null,
							parts: [
								{
									kind: "text",
									text: `Section ${from + i}. A walk along the river.`,
								},
							],
						},
			);
			if (large === "receipt") {
				const center = items.find((i) => i.id === "4000");
				if (center) {
					center.from = "user";
					center.parts[0].text = "Arrived";
				}
			}
			return {
				turns:
					large === "short"
						? items.map((item) => ({ id: item.id, items: [item] }))
						: [{ id: "12", items }],
				users: large === "receipt" ? [pending] : [],
				before: from ? "12" : null,
				item: String(from),
				more: end < w.total,
				running: "12",
				revision: String(end),
			};
		};
	}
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

test("two interrupted journal resolutions and a hidden draft each veto close independently", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1260, height: 840 },
		fixture,
	);
	await page.locator("#page-1").click();
	await page.evaluate(() => {
		window.confirm = () => true;
		window.blocked = {};
		window.writes = [];
		window.settings = {
			a: { held: true, attempt: "1", version: "a1" },
			b: { held: true, attempt: "2", version: "b1" },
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
		await click("Resolve…");
	}
	await click("Close journal");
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
	await expect(dialog).toContainText(/Could not check/);
	assert.equal(await close(), false);
	await expect(dialog).toContainText("Codex #2");
	await page.evaluate(() => {
		window.unreadable = false;

		window.retry = true;
	});
	await click("Check again");
	await click("Retry resolve");
	await expect(dialog).toContainText("Codex #1");
	assert.equal(await close(), false);
	await click("Leave unconfirmed");
	await expect(dialog).toHaveCount(0);
	assert.deepEqual(await page.evaluate(() => window.writes), [
		["a", "resolve", "a1"],
		["b", "resolve", "b1"],
		["b", "resolve", "b1"],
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
	await expect(page.getByRole("button", { name: "Enable…" })).toHaveCount(0);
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

	await click("Resolve…");
	await expect(dialog).toContainText("review is still unconfirmed");
	await expect(dialog.getByRole("button", { name: /Retry/ })).toHaveCount(0);
	await click("Leave unconfirmed");
	assert.deepEqual(await page.evaluate(() => window.calls), [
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
		["Turn 1", "Turns 2–4", "Turn 5", "Turns 6–7"],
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
	await expect(button("Enable…")).toHaveCount(0);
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

	await expect(button("Resolve…")).toHaveCount(0);
	await page.evaluate(() => window.finishReview());
	await expect(panel.getByText("Reviewed without a new entry.")).toBeVisible();
	await expect(button("Generate entry…")).toBeVisible();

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
	await click("Close journal");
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
	await click("Close journal");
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
	await click("Turn 7");
	await page.setViewportSize({ width: 560, height: 360 });
	await back();
	await expect(button("Turn 7")).toBeFocused();
	await expect(button("Turn 7")).toBeInViewport({ ratio: 1 });
	await page.setViewportSize({ width: 560, height: 460 });
	await button("Turn 7").focus();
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
	await expect(button("Turn 7")).toBeFocused();
	assert.equal(await position(), y);
	await page.evaluate(() => {
		window.pages.journalSource = window.original;
	});
	await click("Turn 2");
	await expect(page.getByText(/Exact source unavailable/)).toBeVisible();
	await page.evaluate(async () => {
		window.release({ turns: [{ id: "7", messages: [], status: "late" }] });
		await new Promise(requestAnimationFrame);
	});
	await expect(page.getByText(/Exact source unavailable/)).toBeVisible();
	await back();
	await page.evaluate(() => {
		const { talk, act } = window.pages;
		window.pages.act = async (...args) => {
			const result = await act(...args);
			result.snapshot.change = "1";
			return result;
		};
		let pending;
		window.pages.talk = (id, request) => {
			if (request.kind !== "page") return talk(id, request);
			pending ??= new Promise((resolve) => {
				const page = {
					reset: true,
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
				window.finish = () => resolve(page);
			});
			return pending;
		};
	});
	await click("Close journal");
	await page.evaluate(() => window.publish());
	await page.waitForFunction(() => !!window.finish);
	await click("Journal");
	// Journal keeps the conversation live while a previously requested page arrives.
	await expect(panel.locator(".read-entry")).toContainText([
		"Question 8",
		"Answer 8",
	]);
	await page.evaluate(() => window.finish());
	await expect(panel.locator(".read-entry")).toHaveCount(30);
	await expect(panel.locator(".journal-pane")).toBeVisible();
	await click("Close journal");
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
	const check = (n) => dialog.getByRole("checkbox", { name: `Overview #${n}` });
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
	await expect(dialog).toContainText("Two-tab refresh #1");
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

			if (w.delay && r.before)
				await new Promise((resolve) => {
					w.release = resolve;
				});
			const from = r.after ? Number(r.after) : Math.max(-12, end - 12);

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
	// One provider burst should paint in order across multiple frames.
	const burst =
		"The ferry leaves the north bank at noon. ".repeat(3) +
		"\n\nThe return service leaves from the next landing. ".repeat(2);
	const live = log.locator('[data-writing="true"]');
	await page.evaluate(
		(text) => window.emit({ item: "burst", delta: text }),
		burst,
	);
	await expect(live).toContainText("The");
	const first = await live.textContent();
	assert.ok(burst.startsWith(first) && first.length < burst.length);
	await expect(live).toHaveText(burst);
	await expect
		.poll(() =>
			log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
		)
		.toBeLessThan(3);
	await log.evaluate((el) => {
		el.scrollTop -= 100;
	});
	await expect(page.locator(".read-latest")).toBeVisible();
	const parked = await log.evaluate((el) => el.scrollTop);
	await page.evaluate(() =>
		window.emit({
			item: "burst",
			delta: "\n\n**Next stop** 🚢. The landing is on the left.",
		}),
	);
	await expect(live.locator("strong")).toHaveText("Next stop");
	await expect(live).toContainText("on the left.");
	assert.equal(await log.evaluate((el) => el.scrollTop), parked);
	await page.locator(".read-latest").click();
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.evaluate(
		(text) => window.emit({ item: "reduced", delta: text }),
		burst.repeat(2),
	);
	await expect(live).toHaveText(burst.repeat(2), { timeout: 800 });
	await page.emulateMedia({ reducedMotion: "no-preference" });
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
	await expect(button("Try again")).toBeVisible();
	const anchor = log.getByText(/^Station 12 /);
	const top = async () =>
		anchor.evaluate((el) => el.getBoundingClientRect().top);
	await page.evaluate(() => {
		window.delay = true;
	});
	await button("Try again").click();
	await page.waitForFunction(() => !!window.release);
	await expect(page.locator(".read-loading")).toBeHidden();
	await expect(page.locator(".read-loading")).toBeVisible();
	await page.waitForTimeout(1000);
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
		window.connection(true);
	});
	await expect(page.locator(".chat-error")).toHaveCount(0);
	await log.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect(log.getByText(/^Station -12 /)).toHaveCount(1);
	const before = await page.evaluate(() => window.subscriptions.length);
	await button("Journal").click();
	await button("Messages").click();
	await expect(page.locator(".journal-pane")).toBeVisible();
	await expect(log).toBeVisible();
	await button("Close journal").click();
	assert.equal(await page.evaluate(() => window.subscriptions.length), before);
	await page.evaluate(() =>
		window.listener({ view: "stale", item: "x", delta: "stale word" }),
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
	await expect(page.locator('.chat[data-middle="true"]')).toHaveCount(0);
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
	await page.locator(".more-here").click();
	const row = page.locator(".conversation-item").nth(10);
	const head = row.locator(".session-open");
	await expect(head).toBeInViewport({ ratio: 1 });
	const { x, y, height } = await head.boundingBox();
	await page.mouse.dblclick(x + 35, y + height / 2, { delay: 60 });
	await expect(page.locator('.chat[data-middle="true"]')).toHaveCount(0);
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
		await button("Actions").click();
		await button("Done by you").click();
		await page.waitForFunction(() => window.release !== undefined);
		await expect(page.getByText(/Finding this turn/)).toBeVisible();
		await page.evaluate((ok) => window.release(ok), recovered);
		if (recovered) {
			await expect(page.locator(".read-entry:focus")).toContainText("Answer 8");
			await expect(page.locator(".read-entry:focus")).toBeInViewport();
			await expect(page.getByText(/This turn is unavailable/)).toHaveCount(0);
		} else
			await expect(page.getByText(/Couldn’t load this part/)).toBeVisible();
		assert.deepEqual(errors, []);
	});

for (const width of [1440, 900])
	test(`summary arrives without moving the chat at ${width}`, async (t) => {
		const { page, errors } = await openRenderer(
			t,
			{ width, height: 850 },
			fixture,
			{ reader: true },
		);
		await page.locator("#page-1").click();
		await page.locator(".session-open").first().click();
		const box = page.getByRole("textbox", { name: "Message" });
		const end = page
			.getByText("The hinges are in. I’ll wait for the colour.", {
				exact: true,
			})
			.first();
		await expect(end).toBeVisible();
		await box.fill("Please keep the original sketch.");
		await page.evaluate(() => document.fonts.ready);
		const place = await end.boundingBox();
		for (const [pending, incomplete, label] of [
			[["1"], [], "Waiting to summarize"],
			[[], ["1"], "No summary available yet"],
		]) {
			await page.evaluate(
				([pending, incomplete]) => {
					Object.assign(window.board.reader, { pending, incomplete });
					window.publish();
				},
				[pending, incomplete],
			);
			await expect(page.getByText(label)).toBeVisible();
			assert.deepEqual(await end.boundingBox(), place);
		}
		await page.evaluate(() => {
			const line = (text) => ({ text, turn: "8", at: 1798095600 });
			window.board.lastTurns = {
				1: {
					at: 1798095600,
					reply: "The hinges are in. I’ll wait for the colour.",
				},
				2: { at: 1798093000, reply: "The frame is 40 cm wide." },
			};
			const r = window.board.reader;
			r.lines[1] = {
				outcome: line("The hinges are fitted."),
				needs: { ...line("Send the paint code."), turn: "7" },
				next: line("Paint the frame."),
			};
			Object.assign(r, {
				incomplete: [],
				calls: 12,
				delivered: 12,
				input: 16464,
				cached: 0,
				output: 1576,
			});
			window.publish();
		});
		const link = page.getByRole("button", { name: /Needs you.*paint code/ });
		await expect(link).toBeVisible();
		await expect(box).toBeFocused();
		await expect(box).toHaveValue("Please keep the original sketch.");
		assert.deepEqual(await end.boundingBox(), place);
		mkdirSync("artifacts/reader", { recursive: true });
		await page.screenshot({ path: `artifacts/reader/chat-${width}.png` });
		const source = page.getByText("Please send the paint code.", {
			exact: true,
		});
		await expect(source).not.toBeInViewport();
		await link.click();
		await expect(source).toBeInViewport();
		await page.getByRole("button", { name: "Rig windows" }).click();
		const toggle = page.getByRole("switch", { name: /Summaries/ });
		await expect(toggle).toHaveAttribute("aria-checked", "true");
		const total = page.getByText("Today: 12 summaries", { exact: true });
		await expect(total).toBeVisible();
		await expect(total).toHaveAttribute("title", /16,464 input tokens/);
		await expect(page.locator(".reader-setting")).not.toContainText("tokens");
		await page.screenshot({ path: `artifacts/reader/usage-${width}.png` });
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-checked", "false");
		await page.evaluate(() => {
			window.confirm = () => false;
		});
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-checked", "false");
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "All conversations" }).click();
		const preview = page.locator(".past-words").first();
		await expect(preview).toHaveText("Needs you · The hinges are fitted.");
		await expect(preview.getByText("Needs you", { exact: true })).toHaveCSS(
			"color",
			"rgb(255, 184, 117)",
		);
		await page.screenshot({ path: `artifacts/reader/all-${width}.png` });
		await page.getByPlaceholder("Name, #, node or last words").fill("colour");
		await expect(page.locator(".past-words").first()).toContainText(
			"wait for the colour",
		);
		assert.deepEqual(errors, []);
	});

test("wide chat shares one column from its header to the message box", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 2460, height: 960 },
		fixture,
		{ reader: true },
	);
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	const chat = page.locator(".chat");
	await expect(chat.locator(".write-box")).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
	mkdirSync("artifacts/reader", { recursive: true });
	for (const middle of [false, true]) {
		if (middle)
			await page
				.getByRole("button", { name: "Open in middle", exact: true })
				.click();
		await expect(chat).toHaveAttribute("data-middle", String(middle));
		const column = middle
			? chat
			: page.locator(".here .conversation-item[data-open=true]");
		const head = middle ? ".chat-bar" : ".session-open";
		await column.screenshot({ path: `artifacts/reader/column-${middle}.png` });
		const dims = await column.evaluate(
			(root, head) =>
				[head, ".chat-views", ".read-log", ".write-box"].map((selector) => {
					const element = root.querySelector(selector);
					const rect = element.getBoundingClientRect();
					let parent = element;
					while (
						getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)"
					)
						parent = parent.parentElement;
					return [
						Math.round(rect.x),
						Math.round(rect.right),
						getComputedStyle(parent).backgroundColor,
					];
				}),
			head,
		);
		assert.deepEqual(dims[1], dims[2]);
		assert.deepEqual(dims[2], dims[3]);
		if (middle) assert.deepEqual(dims[0], dims[1]);
		else assert.ok(Math.abs(dims[0][0] - dims[1][0]) < 8);
	}
	assert.deepEqual(errors, []);
});

for (const large of [500, 200, 48])
	test(`Automatic fill after ${large} folded commands`, async (t) => {
		const { page } = await openRenderer(
			t,
			{ width: large === 200 ? 940 : 1440, height: 800 },
			fixture,
			{ large },
		);
		await page.locator("#page-1").click();
		await page.locator(".session-open").first().click();
		await expect(
			page.locator(`.read-log [data-moment="${7999 - large}"]`),
		).toHaveCount(1);
		const log = page.locator(".read-log");
		await expect
			.poll(() => log.evaluate((el) => el.scrollTop / el.clientHeight))
			.toBeGreaterThanOrEqual(2);
		await expect(log.locator(".work-toggle")).toBeInViewport();
		await expect(
			page.getByRole("button", { name: /Load (earlier|later) messages/ }),
		).toHaveCount(0);
		mkdirSync("artifacts/reader", { recursive: true });
		await page.screenshot({ path: `artifacts/reader/filled-${large}.png` });
		const reads = await page.evaluate(() => window.calls.length);
		assert.ok(reads < 18);
		await page.evaluate(async () => {
			for (let frame = 0; frame < 5; frame++)
				await new Promise(requestAnimationFrame);
		});
		assert.equal(await page.evaluate(() => window.calls.length), reads);
		if (large === 48) {
			const toggle = log.locator(".work-toggle");
			const list = log.locator("[data-list]");
			await toggle.click();
			for (const offset of [0, 133]) {
				await list.evaluate((el, y) => {
					el.scrollTop = y;
				}, offset);
				await expect
					.poll(() => list.evaluate((el) => el.scrollTop))
					.toBe(offset);
				await toggle.click();
				await log.evaluate(
					(el, y) => {
						el.scrollTop = el.scrollHeight - el.clientHeight - y;
					},
					offset ? 12 : 0,
				);
				await toggle.click();
				await expect(list).toBeInViewport({ ratio: 0.98 });
				assert.equal(await list.evaluate((el) => el.scrollTop), offset);
			}
		}
		if (large === 500) {
			const first = () =>
				log.locator("[data-moment]").first().getAttribute("data-moment");
			await log.evaluate((el) => el.focus());
			for (const move of ["wheel", "PageUp", "drag", "Home"]) {
				const start = await first();
				await log.hover();
				if (move === "wheel") await page.mouse.wheel(0, -12000);
				else if (move === "drag") {
					const box = await log.boundingBox();
					const y = await log.evaluate(
						(el) =>
							(el.clientHeight * (el.scrollTop + el.clientHeight / 2)) /
							el.scrollHeight,
					);
					await page.mouse.move(box.x + box.width - 3, box.y + y);
					await page.mouse.down();
					await page.mouse.move(box.x + box.width - 3, box.y, { steps: 3 });
					await page.mouse.up();
				} else if (move === "PageUp") {
					for (let i = 0; i < 6; i++) await page.keyboard.down(move);
					await page.keyboard.up(move);
				} else await page.keyboard.press(move);
				await expect.poll(first, { message: move }).not.toEqual(start);
				await expect
					.poll(() => log.evaluate((el) => el.scrollTop / el.clientHeight))
					.toBeGreaterThanOrEqual(2);
			}
		}
	});
test("Large chat resumes by item after restart and reads only new items", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1440, height: 800 },
		fixture,
		{ large: true },
	);
	const log = page.locator(".read-log");
	const row = (n) => log.locator(`[data-moment="${n}"]`);
	const open = async (n) => {
		if (n === 7999) {
			await page.locator("#page-1").click();
			await page.locator(".session-open").first().waitFor();
		}
		return page.evaluate(async (n) => {
			const start = performance.now();
			document.querySelector(n === 7999 ? ".session-open" : "#page-1").click();
			while (!document.querySelector(`[data-moment="${n}"]`)) {
				if (performance.now() - start > 2000)
					throw Error(`Missing section ${n}`);
				await new Promise(requestAnimationFrame);
			}
			document.querySelector(".read-log").getBoundingClientRect();
			return performance.now() - start;
		}, n);
	};
	const cold = await open(7999);
	await expect(row(7999)).toBeInViewport();
	await page.waitForFunction(() => window.view);
	const count = process.env.RIG_TIMED_CHAT ? 60 : 3;
	for (let i = 0; i < count; i++) {
		if (count === 60) await new Promise((r) => setTimeout(r, 1000));
		await page.evaluate(() => {
			window.total++;
			window.emit({ view: window.view, refresh: true });
		});
		await expect(row(8000 + i)).toHaveCount(1);
	}
	assert.equal(
		await page.evaluate(() => window.calls.reduce((n, r) => n + r.count, 0)),
		48 + count,
	);
	await log.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect(row(7904)).toHaveCount(1);
	await row(7933).evaluate((el) => {
		el.scrollIntoView();
		const log = el.closest(".read-log");
		log.scrollTop += 7;
		// Notify the reader in the same task as this scripted move. Otherwise
		// a render can follow the tail before Chromium dispatches scroll.
		log.dispatchEvent(new Event("scroll"));
	});
	const height = (el) =>
		el.getBoundingClientRect().top -
		el.closest(".read-log").getBoundingClientRect().top;
	const offset = await row(7933).evaluate(height);
	await page.locator("#page-2").click();
	await expect(log).toHaveCount(0);
	const warm = await open(7933);
	assert.ok(Math.abs((await row(7933).evaluate(height)) - offset) < 1);
	await page.locator("#page-2").click();
	await page.evaluate(() => window.pages.close());
	const place = await page.evaluate(
		() => JSON.parse(localStorage.layout).reading[0][1],
	);
	assert.equal(place.entry, JSON.stringify(["12", "7933"]));
	await page.reload();
	await page.locator("#page-1").waitFor();
	const restart = await open(7933);
	await expect(row(7933)).toBeInViewport();
	assert.ok(Math.abs((await row(7933).evaluate(height)) - offset) < 1);
	await page.evaluate(() => {
		const layout = JSON.parse(localStorage.layout);
		layout.reading[0][1].entry = JSON.stringify(["12", "4000"]);
		localStorage.layout = JSON.stringify(layout);
	});
	await page.reload();
	await page.locator("#page-1").waitFor();
	await open(4000);
	await expect(row(4000)).toBeInViewport();
	assert.equal(await page.evaluate(() => window.calls[0].item), "4000");
	assert.ok(Math.abs((await row(4000).evaluate(height)) - offset) < 1);
	await log.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await expect(row(4072)).toHaveCount(1);
	await row(4030).evaluate((el) => el.scrollIntoView());
	await page.evaluate(() => {
		window.hold = true;
	});
	await page.locator(".read-latest").click();
	await page.waitForFunction(() => !!window.resume);
	await expect(row(4030)).toBeInViewport();
	await page.evaluate(() => {
		window.hold = false;
		window.resume();
	});
	await expect(row(7999)).toBeInViewport();
	await page.waitForFunction(() => window.view);
	await page.evaluate(() => {
		window.total++;
		window.emit({ view: window.view, refresh: true });
	});
	await expect(row(8000)).toBeInViewport();
	console.log({ cold, warm, restart, count, offset });
	assert.deepEqual(errors, []);
});

test("A sparse command filter fills without a scroll", async (t) => {
	const { page } = await openRenderer(
		t,
		{ width: 1440, height: 800 },
		fixture,
		{ large: "filter" },
	);
	await page.evaluate(() => {
		localStorage.layout = JSON.stringify({
			tabs: [1],
			collapsed: [],
			selected: 1,
			reading: [
				[
					"1",
					{ entry: JSON.stringify(["12", "0"]), offset: 21, stepOffset: 0 },
				],
			],
		});
	});
	await page.reload();
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	const list = page.locator("[data-list]");
	await expect(list).toBeVisible();
	await list.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect.poll(() => list.evaluate((el) => el.scrollTop)).toEqual(0);
	await page.getByRole("button", { name: "Failed 1", exact: true }).click();
	await expect(list.locator('[data-step="70"]')).toBeVisible();
});
for (const output of [false, true])
	test(`A long command group stays at the same step across a prepend and restart (output ${output})`, async (t) => {
		const { page, errors } = await openRenderer(
			t,
			{ width: 1440, height: 800 },
			fixture,
			{ large: "steps" },
		);
		await page.locator("#page-1").click();
		await page.evaluate(() => {
			window.hold = true;
		});
		await page.locator(".session-open").first().click();
		const log = page.locator(".read-log");
		await expect(log).not.toContainText("Reading…");
		await expect(log).toContainText("Reading…");
		await page.evaluate(() => {
			window.hold = false;
			window.holdEarlier = true;
			const first = window.resume;
			window.resume = null;
			first();
		});
		await log.locator(".work-toggle").click();
		const step = log.locator('[data-step="7972"]');
		const height = (el) =>
			el.getBoundingClientRect().top -
			el.closest(".work-scroll").getBoundingClientRect().top;
		await step.evaluate((el) => {
			el.scrollIntoView();
			el.closest(".work-scroll").scrollTop += 4;
		});
		await expect(step).toBeInViewport();
		const offset = await step.evaluate(height);
		await step.hover();
		// Hold the page until the wheel has landed, then check the very same
		// row before and after prepending. No scroll correction from the test.
		await page.waitForFunction(() => !!window.resume);
		await page.mouse.wheel(0, -900);
		await expect
			.poll(() => log.locator("[data-list]").evaluate((el) => el.scrollTop))
			.toBe(0);
		const first = log.locator('[data-step="7953"]');
		const before = await first.evaluate(height);
		if (output) await first.click();
		await page.evaluate(() => {
			window.holdEarlier = false;
			window.resume();
		});
		if (output) {
			await expect(log.locator(".work-toggle")).toContainText(
				/Ran (?:9[0-9]|[1-9][0-9]{2,}) commands/,
			);
			await log.getByText("All steps").click();
		}
		await expect(log.locator('[data-step="7904"]')).toHaveCount(1);
		assert.ok(Math.abs((await first.evaluate(height)) - before) < 1);
		await step.evaluate(async (el) => {
			el.scrollIntoView();
			el.closest(".work-scroll").scrollTop += 4;
			await new Promise(requestAnimationFrame);
		});
		await expect
			.poll(async () => Math.abs((await step.evaluate(height)) - offset))
			.toBeLessThan(1);
		await page.evaluate(() => window.pages.close());
		await page.reload();
		await page.locator("#page-1").click();
		await expect(step).toBeInViewport();
		assert.ok(Math.abs((await step.evaluate(height)) - offset) < 1);
		assert.equal(await page.evaluate(() => window.calls[0].item), "7972");
		await step.hover();
		await page.mouse.wheel(0, 900);
		await expect(log.locator('[data-step="7999"]')).toHaveCount(1);
		assert.deepEqual(errors, []);
	});

for (const large of ["short", "receipt", "mixed"])
	test(`A middle range keeps its position and news across visits (${large})`, async (t) => {
		const { page, errors } = await openRenderer(
			t,
			{ width: 1440, height: 740 },
			fixture,
			{ large },
		);
		await page.evaluate((large) => {
			localStorage.layout = JSON.stringify({
				tabs: [1],
				collapsed: [],
				selected: 1,
				reading: [
					[
						"1",
						{
							entry: JSON.stringify([
								large === "short" ? "4000" : "12",
								"4000",
							]),
							offset: -7,
						},
					],
				],
			});
		}, large);
		await page.reload();
		await page.locator("#page-1").click();
		await page.locator(".session-open").first().click();
		const item = page.locator('[data-moment="4000"]');
		await expect(item).toBeInViewport();
		const height = (el) =>
			el.getBoundingClientRect().top -
			el.closest(".read-log").getBoundingClientRect().top;
		if (large === "mixed")
			await expect(page.locator('[data-moment="4031"]')).toBeInViewport();
		await expect
			.poll(async () => Math.abs((await item.evaluate(height)) + 7))
			.toBeLessThan(1);
		if (large === "receipt") {
			await expect(item).toContainText("Rig delivery");
			await page.locator("#page-2").click();
			await page.evaluate(() => {
				window.confirmed = true;
			});
			await page.locator("#page-1").click();
			await expect(item).toContainText("Letter received");
			assert.equal(
				await page.evaluate(
					() => window.calls.filter((r) => !r.before && !r.after).length,
				),
				1,
			);
		} else if (large === "short") {
			await page.locator(".read-log").evaluate((el) => {
				el.scrollTop = 0;
			});
			await expect(page.locator('[data-moment="3977"]')).toHaveCount(1);
		}
		assert.deepEqual(errors, []);
	});
for (const width of [1440, 760])
	test(`Node groups and a lost start reply at ${width}`, async (t) => {
		const { page: p, errors } = await openRenderer(
			t,
			{ width, height: 900 },
			fixture,
			{ inside: true },
		);
		const shot = async (name) => {
			await p.evaluate(() => document.fonts.ready);
			await p.screenshot({ path: resolve(dir, `${name}-${width}.png`) });
		};
		const dir = mkdtempSync(resolve("artifacts/node-"));
		console.log(dir);
		const box = p.locator(".ready-chat textarea");
		const list = p.locator(".here");
		await p.locator("#page-1").click();
		await expect(list.locator(".older button")).toHaveText(/Older · 1/);
		await expect(list.locator(".session-open")).toHaveCount(0);
		await shot("old");
		await list.locator(".older button").click();
		const find = list.getByRole("searchbox");
		await find.fill("none");
		await expect(list).toContainText("No conversations found");
		await find.fill("41");
		await expect(list.locator(".session-open")).toContainText("Earlier survey");
		await p.locator(".make-conversation").click();
		await box.fill("Check the winter ferry timetable");
		await p.locator("#page-2").click();
		await expect(box).toHaveCount(0);
		await p.locator("#page-1").click();
		await expect(box).toHaveValue("Check the winter ferry timetable");
		await box.press("Enter");
		await expect(p.locator(".ready-chat")).toContainText("Check launch");
		await expect(list).toContainText("Older · 1");
		if (width === 760) {
			await p.evaluate(() => {
				window.pages.snapshot = async () => ({
					...(await window.pages.list()),
					sequence: 1,
				});
				window.refreshList();
			});
			await expect(list.locator(".session-open").first()).toContainText(
				"Check the winter ferry timetable",
			);
			await expect(box).toHaveCount(0);
		} else {
			await p.locator("#page-2").click();
			await p.locator("#page-1").click();
			await p.getByRole("button", { name: "Check launch" }).click();
		}
		await expect(box).toHaveCount(0);
		await expect(p.locator(".started-on")).toContainText(
			"Started on: Coastal walks #1",
		);
		await expect(list.locator(".session-open").first()).toContainText(
			"Check the winter ferry timetable",
		);
		await expect(list.locator(".chat")).toBeVisible();
		await expect(
			list.getByRole("button", { name: "Send", exact: true }),
		).toBeInViewport({ ratio: 1 });
		await shot("launched");
		await list.getByRole("button", { name: "Close conversation" }).click();
		await expect(list.locator("h2")).toHaveText([
			"Conversations",
			"Finished lately",
			"Moved elsewhere",
		]);
		await expect(list.locator(".session-open")).toHaveCount(5);
		await expect(list.locator(".older button")).toHaveText(/Older · 2/);
		await expect(
			list.locator(".session-open").filter({ hasText: "Tide tables" }),
		).toHaveCount(1);
		await list.locator(".older button").click();
		await expect(list.locator(".session-open")).toHaveCount(7);
		assert.equal(await p.evaluate(() => window.writes), 1);
		await list.evaluate((el) => (el.scrollTop = 0));
		await shot("groups");
		await list
			.getByRole("searchbox", { name: "Search older conversations" })
			.fill("harbour");
		await expect(list.locator(".session-open")).toHaveCount(6);
		await expect(list.getByText("Harbour map", { exact: true })).toHaveCount(1);
		await list.locator(".older button").click();
		const moved = list.locator("h2").filter({ hasText: "Moved elsewhere" });
		const firstMoved = list
			.locator("h2 + .conversation-item")
			.filter({ hasText: "Island guide" });
		await expect(firstMoved).toHaveCount(1);
		// Undo expires after a day. The node still has the same Done receipt.
		await p.evaluate(() => {
			window.board.rows = window.board.rows.filter((r) => r.id !== "105");
			window.board.settled["105"] = Date.now() / 1000 - 86400;
			window.publish();
		});
		const latest = list.locator("h2").filter({ hasText: "Finished lately" });
		await expect(latest).toBeVisible();
		await p.evaluate(() => {
			window.board.settled["105"] = Date.now() / 1000 - 3 * 86400;
			window.publish();
		});
		await expect(latest).toHaveCount(0);
		await expect(list.locator(".older button")).toHaveText(/Older · 3/);

		// Return the worker, move its pilot, then end both visits together.
		for (const [sequence, pilotHere, workerHere] of [
			[2, true, true],
			[3, false, true],
			[4, false, false],
		]) {
			await p.evaluate(
				async ([sequence, here, workerHere]) => {
					const snapshot = await window.pages.list();
					const pilot = snapshot.rows.find((r) => r.number === 102);
					const worker = snapshot.rows.find((r) => r.number === 106);
					worker.nodes = workerHere ? [1] : [2];
					if (!here) {
						pilot.nodes = [2];
						pilot.stretches = [{ node: 1, ended: Date.now() }];
					}

					window.pages.snapshot = async () => ({ ...snapshot, sequence });
					window.refreshList(sequence);
				},
				[sequence, pilotHere, workerHere],
			);
			await expect(moved).toHaveCount(pilotHere ? 0 : 1);
			await expect(
				list.getByRole("group", { name: "Codex #106", exact: true }),
			).toHaveCount(1);
			if (!workerHere)
				await expect(
					moved.locator("+ .conversation-item .side-tree"),
				).toContainText("Island guide");
			if (!pilotHere)
				await expect(moved.locator("+ .conversation-item")).toContainText(
					"Check the winter ferry timetable",
				);
		}
		assert.deepEqual(errors, []);
	});

for (const accepted of [false, true])
	test(`Close during a node start waits for acceptance (${accepted})`, async (t) => {
		const { page: p } = await openRenderer(
			t,
			{ width: 1440, height: 900 },
			fixture,
			{ inside: true },
		);
		await p.locator("#page-1").click();
		await p.evaluate(() => {
			const normal = window.pages.conversation;
			window.pages.conversation = async (r) => {
				if (r.action !== "write") return normal(r);
				return new Promise((resolve) => {
					window.releaseStart = (ok) =>
						resolve(
							ok
								? {
										rows: [
											{
												key: r.key,
												number: 102,
												bound: true,
												name: r.text,
												nodes: [1],
												provider: "codex",
												cwd: "/test",
											},
										],
									}
								: { message: "Cannot start now." },
						);
				});
			};
		});
		const box = p.locator(".ready-chat textarea");
		await p.locator(".make-conversation").click();
		await box.fill("Review Friday's timetable");
		await box.press("Enter");
		await p.waitForFunction(() => !!window.releaseStart);
		assert.equal(
			await p.evaluate(async (ok) => {
				const closing = window.pages.close();
				window.releaseStart(ok);
				return closing;
			}, accepted),
			accepted,
		);
		if (accepted) return;
		await expect(p.locator(".ready-chat")).toContainText("Cannot start now.");
		await expect(box).toBeEditable();
		await expect(box).toHaveValue("Review Friday's timetable");
	});

test("an unsaved node draft blocks close and retries the latest edit", async (t) => {
	const { page: p } = await openRenderer(
		t,
		{ width: 1440, height: 900 },
		fixture,
		{ inside: true },
	);
	await p.locator("#page-1").click();
	await p.locator(".make-conversation").click();
	const field = p.locator(".ready-chat textarea");
	await p.evaluate(() => {
		window.pages.nodeDraft = async () => {
			throw Error("Disk full");
		};
	});
	await field.fill("Check the return route.");
	await expect(p.getByRole("alert")).toContainText("save the first message");
	assert.equal(await p.evaluate(() => window.pages.close()), false);
	await expect(field).toHaveValue("Check the return route.");
	await p.evaluate(() => {
		window.pages.nodeDraft = async (d) => {
			window.savedStart = d;
		};
	});
	await field.fill("Check the return route on Sunday.");
	assert.equal(await p.evaluate(() => window.pages.close()), true);
	assert.equal(
		await p.evaluate(() => window.savedStart.text),
		"Check the return route on Sunday.",
	);
});
for (const width of [760, 1440])
	test(`Team selection follows the worker across regrouping at ${width}`, async (t) => {
		const { page: p, errors } = await openRenderer(
			t,
			{ width, height: 900 },
			fixture,
			{ teams: true, extra: 2, reader: true },
		);
		const list = p.locator(".here");
		const team = list.getByRole("group", { name: "Team", exact: true });
		const row = (n) =>
			list
				.getByRole("group", { name: `Codex #${n}`, exact: true })
				.locator(".session-open");
		const shot = async (name) => {
			await p.evaluate(() => document.fonts.ready);
			await p.screenshot({ path: resolve(dir, `${name}-${width}.png`) });
		};
		mkdirSync("artifacts", { recursive: true });
		const dir = mkdtempSync(resolve("artifacts/teams-"));
		console.log(dir);
		await p.locator("#page-1").click();
		await expect(team.locator(".session-open")).toHaveCount(3);
		await expect(row(3)).toContainText("Asks permission");
		await shot("folded");
		await row(1).click();
		await expect(list.locator(".read-log")).toContainText(
			"page sequence first",
		);
		const draft = list.getByRole("textbox", { name: "Message" });
		await draft.fill("Pilot only");
		const heading = list.getByRole("group", { name: "Selected conversation" });
		const geometry = async () => {
			const rail = await team.boundingBox();
			const title = await heading.boundingBox();
			const reader = await list.locator(".chat").boundingBox();
			const reply = await draft.boundingBox();
			assert.ok(rail.x >= reader.x + reader.width - 1);
			assert.ok(
				rail.y <= title.y && rail.y + rail.height >= reply.y + reply.height,
			);
			assert.ok(rail.width < reader.width);
			return rail;
		};
		await expect(heading).toContainText("Migration tests needs you");
		await p.mouse.move(5, 5);
		await shot("pilot");
		const rail = await geometry();
		await row(2).press("Shift+F10");
		const actions = p.getByRole("dialog", { name: "Codex #2 actions" });
		const pin = actions.getByRole("button", { name: "Pin Live page sequence" });
		await pin.click();
		await expect(actions).toHaveCount(0);
		await row(2).press("Shift+F10");
		await actions
			.getByRole("button", { name: "Unpin Live page sequence" })
			.click();
		await expect(actions).toHaveCount(0);
		await expect(draft).toHaveValue("Pilot only");
		await list.locator(".neighbors").getByText("Overview").click();
		await p
			.locator(".companions .neighbors")
			.getByText("Migration tests")
			.click();
		await expect(p.locator(".chat")).toHaveCount(1);
		await expect(team.locator("[aria-current=true]")).toContainText(
			"Migration tests",
		);
		await p
			.locator(".companions")
			.getByRole("button", { name: "Close all" })
			.click();
		await expect(list.locator(".permission")).toContainText("cargo test");
		await expect(draft).toHaveValue("");
		await expect(list.locator(".read-log")).toContainText(
			"migration on a copy",
		);
		await expect(list.getByRole("button", { name: "Deny" })).toBeInViewport({
			ratio: 1,
		});
		await expect(heading).toContainText("Migration tests");
		await expect(heading).toContainText("Asks permission");
		await p.mouse.move(5, 5);
		await shot("worker");
		assert.deepEqual(await geometry(), rail);
		await list.getByRole("button", { name: "Deny" }).click();
		await expect
			.poll(() => p.evaluate(() => window.answer))
			.toMatchObject({ id: "0", decision: "decline", key: "migration" });
		await row(2).click();
		await expect(list.locator(".permission")).toHaveCount(0);
		await draft.fill("Worker draft");
		await draft.press("Home");
		// Split the worker into a fresh team while typing.
		await p.evaluate(() => window.move(1, 1, undefined));
		await expect(team.locator(".session-open")).toHaveCount(2);
		await expect(draft).toBeFocused();
		await p.keyboard.insertText("Keep ");
		await expect(draft).toHaveValue("Keep Worker draft");
		await list.getByRole("button", { name: "Working nodes" }).click();
		const dialog = p.getByRole("dialog", { name: "Working nodes" });
		await dialog
			.getByRole("button", { name: /Work on/ })
			.first()
			.click();
		await p.evaluate(() => window.move(2, 1, "1"));
		await expect(team.locator(".session-open")).toHaveCount(3);
		await p.evaluate(() => window.loseLink());
		await expect(dialog).toContainText("Change unconfirmed");
		await dialog.getByRole("button", { name: "Done" }).click();
		await row(3).click();
		await draft.fill("Tst");
		await list.getByRole("button", { name: "Open in middle" }).click();
		await draft.press("Home");
		await draft.press("ArrowRight");
		await p.evaluate(() => window.move(3, 2, undefined));
		await expect(list.locator(".side-tree .session-open")).toHaveCount(2);
		await expect(draft).toBeFocused();
		await p.keyboard.insertText("e");
		await expect(draft).toHaveValue("Test");
		await list.getByRole("button", { name: "Working nodes" }).click();
		await dialog
			.getByRole("button", { name: /Work on/ })
			.first()
			.click();
		await p.evaluate(() => window.move(4, 2, "2"));
		await expect(list.locator(".side-tree .session-open")).toHaveCount(3);
		await p.evaluate(() => window.loseLink());
		await expect(dialog).toContainText("Change unconfirmed");
		await dialog.getByRole("button", { name: "Done" }).click();
		await p.evaluate(() => window.move(5, 2, undefined));
		await p.getByRole("button", { name: "Back", exact: true }).click();
		await expect(row(3)).toHaveCount(0);
		await p.getByRole("button", { name: "Forward", exact: true }).click();
		await expect(p.locator(".composer textarea")).toHaveValue("Test");
		assert.deepEqual(errors, []);
	});

test("A tall team scrolls separately and opens its last worker first", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 560, height: 360 },
		fixture,
		{ teams: true, extra: 12, reader: true },
	);
	await page.locator("#page-1").click();
	const team = page
		.locator(".here")
		.getByRole("group", { name: "Team", exact: true });
	const rows = team.locator(".session-open");
	await rows.last().click();
	await expect(rows.last()).toBeInViewport({ ratio: 1 });
	await expect(rows.last()).toBeFocused();
	await expect(team.locator("[aria-current=true]")).toContainText("Review 14");
	const top = (await team.boundingBox()).y;
	await rows.first().click();
	await expect(rows.first()).toBeInViewport({ ratio: 1 });
	assert.equal((await team.boundingBox()).y, top);
	await expect(page.locator(".here .read-log")).toBeInViewport();
	const reply = page.locator(".here .composer textarea");
	await reply.fill("Pilot text");
	await expect(reply).toBeInViewport({ ratio: 1 });
	await expect(rows.first()).toBeInViewport({ ratio: 1 });
	await expect(page.locator(".here .write-send")).toBeInViewport({ ratio: 1 });
	await page.screenshot({ path: "artifacts/tall-team.png" });
	await rows.last().click();
	await rows.last().press("Enter");
	await expect(rows.last()).toBeInViewport({ ratio: 1 });
	await expect(rows.last()).toBeFocused();
	await expect(page.locator(".here .chat")).toHaveCount(0);
	assert.deepEqual(errors, []);
});

test("A held worker stays visible when it leaves and rejoins the team", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1440, height: 900 },
		fixture,
		{ teams: true, extra: 2, reader: true },
	);
	await p.locator("#page-1").click();
	const list = p.locator(".here");
	await list.getByText("Rig pilot", { exact: true }).click();
	await list.locator(".neighbors").getByText("Overview").click();
	await p
		.locator(".companions .neighbors")
		.getByText("Migration tests")
		.click();
	await list.locator(".chat-bar.session").hover();
	await list.getByRole("button", { name: "Hold Migration tests" }).click();
	await list.locator(".composer textarea").fill("Keep me");
	await expect(p.locator(".chat")).toHaveCount(1);
	await p.evaluate(() => window.move(1, 2, undefined));
	await expect(p.locator(".held .composer textarea")).toHaveValue("Keep me");
	await expect(p.locator(".chat")).toHaveCount(1);
	await p.evaluate(() => window.move(2, 2, "2"));
	await expect(list.locator(".composer textarea")).toHaveValue("Keep me");
	await expect(p.locator(".chat")).toHaveCount(1);
	assert.deepEqual(errors, []);
});

test("Folding a filtered team hands focus back once", async (t) => {
	const { page: p } = await openRenderer(
		t,
		{ width: 1440, height: 900 },
		fixture,
		{ teams: true, extra: 6, reader: true },
	);
	await p.evaluate(() => {
		for (const row of window.board.rows.slice(4))
			row.pilot = row.id === "8" ? "7" : undefined;
		window.publish();
	});
	await p.locator("#page-1").click();
	const list = p.locator(".here");
	const more = list.locator(".more-here");
	const pilot = list.locator('[aria-label="Codex #7"] .session-open');
	await more.click();
	await pilot.press("Shift+F10");
	await p.keyboard.press("Escape");
	await expect(pilot).toBeFocused();
	await expect(list.locator(".chat")).toHaveCount(0);
	await pilot.press("Shift+F10");
	await p.getByRole("button", { name: "Read in Rig" }).press("Enter");
	await expect(pilot).toBeFocused();
	await p.keyboard.press("Enter");
	await expect(list.locator(".chat")).toHaveCount(0);
	for (const index of [7, 6]) {
		await pilot.click();
		await more.click();
		await pilot.click();
		await expect(pilot).toHaveCount(0);
		await expect(more).toBeFocused();
		const editor = p.locator(".cm-content").first();
		await editor.click();
		await p.evaluate((i) => {
			Object.assign(window.board.rows[i], {
				section: "Your turn",
				reason: "Asks permission",
				activity: "Waiting",
			});
			window.publish();
		}, index);
		await expect(pilot).toBeVisible();
		await expect(editor).toBeFocused();
		await p.keyboard.insertText("Keep typing");
		await expect(editor).toContainText("Keep typing");
		await p.evaluate((i) => {
			Object.assign(window.board.rows[i], {
				section: "Working",
				reason: "Working",
				activity: "Working",
			});
			window.publish();
		}, index);
		await expect(pilot).toHaveCount(0);
		await more.click();
	}
});

test("Another team's priority preserves the visible reader", async (t) => {
	const { page: p } = await openRenderer(
		t,
		{ width: 760, height: 820 },
		fixture,
		{ teams: true, extra: 6, reader: true },
	);
	await p.evaluate(() => {
		Object.assign(window.board.rows[2], {
			section: "Working",
			reason: "Working",
			activity: "Working",
		});
		for (const row of window.board.rows.slice(4)) row.pilot = "4";
		window.publish();
	});
	await p.locator("#page-1").click();
	const list = p.locator(".here");
	const member = (n) =>
		list.locator(`[aria-label="Codex #${n}"] .session-open`);
	await member(2).click();
	const draft = list.locator(".composer textarea");
	const log = list.locator(".read-log");
	await expect(log).toContainText("Panel 15");
	await draft.fill("Worker only");
	await log.evaluate((e) => {
		e.scrollTop = 60;
		e.dispatchEvent(new Event("scroll"));
	});
	for (const urgent of [true, false]) {
		await p.evaluate((u) => {
			Object.assign(
				window.board.rows[4],
				u
					? {
							section: "Your turn",
							reason: "Asks permission",
							activity: "Waiting",
						}
					: { section: "Working", reason: "Working", activity: "Working" },
			);
			window.publish();
		}, urgent);
		await expect(list.locator(".session-open").first()).toContainText(
			urgent ? "Editor drafts" : "Rig pilot",
		);
		await expect(draft).toBeFocused();
		await expect(draft).toHaveValue("Worker only");
		await expect.poll(() => log.evaluate((e) => e.scrollTop)).toBe(60);
		for (const el of [draft, log, member(2)])
			await expect(el).toBeInViewport({ ratio: 0.98 });
	}
	await member(1).click();
	await expect(log).toBeInViewport({ ratio: 0.98 });
	await member(2).click();
	await expect(draft).toHaveValue("Worker only");
});

test("Unnamed workers keep their numbers and own approval at split width", async (t) => {
	const { page: p } = await openRenderer(
		t,
		{ width: 960, height: 760 },
		fixture,
		{ teams: true, extra: 2, reader: true, unnamed: true },
	);
	await p.locator("#page-1").click();
	const list = p.locator(".here");
	for (const n of [0, 3, 4]) {
		if (n)
			await list.locator(`[aria-label="Codex #${n}"] .session-open`).click();
		for (const id of [3, 4]) {
			const label = list.locator(`[aria-label="Codex #${id}"] .reference bdi`);
			await expect(label).toHaveText(`#${id}`);
			assert.ok(await label.evaluate((e) => e.clientWidth >= e.scrollWidth));
		}
		if (n) {
			await expect(list.locator("[aria-current=true]")).toContainText(`#${n}`);
			await list.getByRole("button", { name: "Deny" }).click();
			await expect
				.poll(() => p.evaluate(() => window.answer?.id))
				.toBe(String(n - 3));
		}
	}
});

for (const height of [900, 360])
	test(`Hold leaves the team and permission usable at 560 by ${height}`, async (t) => {
		const { page: p, errors } = await openRenderer(
			t,
			{ width: 1440, height: 900 },
			fixture,
			{ teams: true, extra: 2, reader: true },
		);
		await p.locator("#page-1").click();
		const list = p.locator(".here");
		const row = (n) =>
			list
				.getByRole("group", { name: `Codex #${n}`, exact: true })
				.locator(".session-open");
		await row(1).click();
		const draft = list.locator(".composer textarea");
		await draft.fill("Preserve pilot");
		if (height === 900) {
			await row(2).press("Shift+F10");
			await p
				.getByRole("dialog")
				.getByRole("button", { name: "Hold Live page sequence" })
				.click();
		} else {
			await row(4).hover();
			await list.getByRole("button", { name: "Hold Editor drafts" }).click();
		}
		const heldDraft = p.locator(".held .composer textarea");
		await heldDraft.fill("Held draft");
		await row(3).click();
		const deny = list.getByRole("button", { name: "Deny" });
		await expect(deny).toBeVisible();
		await p.setViewportSize({ width: 560, height });
		const chat = await list.locator(".chat").boundingBox();
		const heading = await list.locator(".team-heading").boundingBox();
		const tree = await list.locator(".side-tree").boundingBox();
		const held = await p.locator(".held").boundingBox();
		assert.ok(chat.width > 190 && held.y + held.height <= heading.y);
		assert.ok(
			tree.x >= heading.x + heading.width - 1 &&
				tree.x >= chat.x + chat.width - 1,
		);
		await expect(list.locator(".permission")).toContainText("cargo test");
		await deny.click();
		await expect
			.poll(() => p.evaluate(() => window.answer))
			.toMatchObject({ id: "0", decision: "decline", key: "migration" });
		await draft.focus();
		await p.keyboard.insertText("Worker");
		await expect(draft).toHaveValue("Worker");
		await list
			.getByRole("button", { name: "Send", exact: true })
			.click({ trial: true });
		await row(1).press("Enter");
		await expect(draft).toHaveValue("Preserve pilot");
		await p.setViewportSize({ width: 1440, height: 900 });
		await expect(row(1)).toBeFocused();
		await expect(list.locator("[aria-current=true]")).toContainText(
			"Rig pilot",
		);
		await expect(heldDraft).toHaveValue("Held draft");
		await row(3).click();
		await expect(draft).toHaveValue("Worker");
		assert.deepEqual(errors, []);
	});

test("Reported workers stay available without filling the sidebar, dashboard or chat", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1440, height: 900 },
		fixture,
		{ teams: true, extra: 14, reader: true, reported: true },
	);
	const rail = p.locator(".rail-chat");
	await expect(rail.first()).toBeVisible();
	const before = await rail.count();
	const dashboard = await p.locator(".db-team .db-row").count();
	await p.locator("#page-1").click();
	const list = p.locator(".here");
	const tree = list.locator(".side-tree");
	await tree.locator(".session-open").first().click();
	await p.screenshot({ path: "artifacts/team.png" });
	assert.deepEqual(
		[before, dashboard, await tree.locator(".session-open").count()],
		[1, 1, 2],
	);
	await expect(rail.locator(".rail-workers")).toHaveAttribute(
		"title",
		"1 active · 14 finished",
	);
	await tree.getByText("Finished · 14").click();
	await tree.locator(".session-open").last().click();
	await expect(list.locator(".team-heading")).toContainText("Review 16");
	await list.getByRole("button", { name: "Hide team", exact: true }).click();
	await expect(tree).toBeHidden();
	await expect(list.locator(".chat")).toBeVisible();
	await list.getByRole("button", { name: "Show team", exact: true }).click();
	await expect(tree.locator("[aria-current=true]")).toContainText("Review 16");
	assert.deepEqual(errors, []);
});

test("A nested approval stays visible exactly once even with its team folded", async (t) => {
	const { page: p } = await openRenderer(
		t,
		{ width: 1440, height: 900 },
		fixture,
		{ teams: true, extra: 6, reader: true },
	);
	const rail = p.locator(".rail-chat");
	await expect(rail).toHaveCount(3);
	await expect(rail.first()).toContainText("Migration tests");
	await expect(p.locator(".db-row[data-id='3']")).toBeVisible();
	await p.getByRole("button", { name: "Show workers of Rig pilot #1" }).click();
	await expect(rail).toHaveCount(8);
	await p.getByRole("button", { name: "Hide workers of Rig pilot #1" }).click();
	await expect(rail.first()).toContainText("Migration tests");
});

test("Main keeps drafts with their recipients and title hints never apply without a choice", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1380, height: 815 },
		fixture,
		{ homes: true, extra: 1 },
	);
	await p.locator("#page-1").click();
	const main = p.getByLabel("Main conversation");
	const draft = p.locator(".here .chat textarea");
	const openMain = p.locator(".main-chat button");
	await openMain.click();
	await expect(main).toHaveValue("a");
	await expect(
		p.getByRole("heading", { name: "Also working here" }),
	).toBeVisible();
	await expect(draft).toBeEditable();
	await draft.fill("Keep this with Claude integration");
	await main.selectOption("b");
	await expect(main).toHaveValue("b");
	await expect(draft).toHaveValue("Keep this with Claude integration");
	await openMain.click();
	await expect(draft).toHaveValue("");
	await main.selectOption("a");
	await expect(main).toHaveValue("a");
	await openMain.click();
	await expect(draft).toHaveValue("Keep this with Claude integration");
	await p.screenshot({ path: "artifacts/home-main.png" });
	await p.getByLabel("Suggest titles for this node").click();
	const dialog = p.getByRole("dialog", { name: "Title suggestions" });
	await dialog.getByLabel("Naming hint").fill("Emphasize chat");
	await dialog.getByText("Try again", { exact: true }).click();
	await expect(
		dialog.getByText("Claude chat support", { exact: true }),
	).toBeVisible();
	await expect(p.getByLabel("Node title", { exact: true })).toHaveValue(
		"Claude support",
	);
	await p.screenshot({ path: "artifacts/home-titles.png" });
	await dialog.getByText("Close", { exact: true }).click();
	await p.evaluate(() => {
		window.pages.suggestTitles = () =>
			new Promise((resolve) => {
				window.releaseNames = resolve;
			});
	});
	await p.getByLabel("Suggest titles for this node").click();
	await dialog.getByText("Try again", { exact: true }).click();
	await p.waitForFunction(() => !!window.releaseNames);
	await p.evaluate(async () => {
		await window.pages.organize({ action: "lockNode", node: 1, locked: true });
		window.releaseNames(["Late suggestion"]);
	});
	await expect(dialog.getByRole("alert")).toContainText("lock changed");
	await expect(dialog.getByText("Late suggestion")).toHaveCount(0);
	await dialog.getByText("Close", { exact: true }).click();
	await expect(p.getByLabel("Unlock title for this node")).toBeVisible();
	await expect(p.getByLabel("Suggest titles for this node")).toHaveCount(0);
	await p.setViewportSize({ width: 760, height: 740 });
	await p.screenshot({ path: "artifacts/home-small.png" });
	assert.deepEqual(errors, []);
});

test("Title reader filters repeated, multiline and unchanged names in a single call", async () => {
	const { default: suggest } = await import("./title-reader.cjs");
	const input = {
		evidence: { title: "Rough" },
		hint: "Keep short",
		previous: ["Old idea"],
	};
	let calls = 0;
	const result = await suggest(
		input,
		new AbortController().signal,
		async (words, signal, prompt) => {
			calls++;
			assert.deepEqual(JSON.parse(words), input);
			assert.equal(signal.aborted, false);
			assert.equal(prompt.outputSchema.additionalProperties, false);
			return {
				answer: {
					titles: [
						"Rough",
						"First ",
						"First",
						"bad\nname",
						null,
						"Second",
						"Third",
						"Fourth",
					],
				},
			};
		},
	);
	assert.equal(calls, 1);
	assert.deepEqual(result, ["First", "Second", "Third"]);
});

test("Conversation sidebar keeps home branches stable across spaces and attention changes", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1320, height: 940 },
		fixture,
		{ reader: true, teams: true, extra: 7, sidebar: true },
	);
	const list = p.locator('.rail section[aria-label="Conversations"]');
	await p
		.getByRole("button", { name: "Fill sidebar with Conversations" })
		.click();
	await p.mouse.move(500, 50);
	await expect(list.getByText("Recently done")).toBeInViewport();
	await p.screenshot({ path: "artifacts/sidebar.png" });
	await expect(list.getByText("Needs you", { exact: true })).toBeVisible();
	const titles = () => list.locator(".rail-chat bdi");
	await expect(titles()).toHaveText([
		"Approve build",
		"Migration tests",
		"Sidebar design",
		"Keyboard shortcuts",
		"Release notes",
	]);
	await expect(list.getByText("Studio", { exact: true })).toHaveCount(1);
	await expect(list.getByText("Empty root", { exact: true })).toHaveCount(0);
	await list.getByText("Recently done").click();
	await expect(titles()).toHaveText([
		"Approve build",
		"Migration tests",
		"Sidebar design",
		"Keyboard shortcuts",
		"Release notes",
		"Fresh result",
		"Old result",
	]);
	await list.getByRole("button", { name: /Show workers/ }).click();
	await expect(list.getByText("Layout review")).toBeVisible();
	await p
		.getByRole("button", {
			name: "Fill sidebar with Conversations",
			exact: false,
		})
		.first()
		.click();
	for (const name of ["Studio only", "Both roots"]) {
		await p.getByRole("button", { name, exact: true }).click();
		await expect(list.getByText("Studio", { exact: true })).toHaveCount(
			name === "Studio only" ? 0 : 1,
		);
		await expect(list.getByText("Empty root", { exact: true })).toHaveCount(0);
	}
	await p.evaluate(() => {
		Object.assign(window.board.rows[0], {
			section: "Your turn",
			reason: "Needs an answer",
			activity: "Waiting",
			since: Date.now() / 1000,
		});
		window.publish();
	});
	await expect(titles().first()).toHaveText("Sidebar design");
	await expect(list.getByText("Needs you ↗")).toBeVisible();
	await expect(list.getByText("Keyboard shortcuts")).toBeVisible();
	await list.getByText("Needs you ↗").click();
	await expect(list.locator(".rail-row[aria-current=true] bdi")).toHaveText(
		"Sidebar design",
	);
	await p.evaluate(() => {
		const r = window.board.rows[0];
		Object.assign(r, {
			section: "Your turn",
			activity: "Finished",
			reason: "Finished",
		});
		window.publish();
	});
	await expect(list.getByText("Needs you ↗")).toHaveCount(0);
	await expect(list.locator(".rail-row[aria-current=true] bdi")).toHaveText(
		"Sidebar design",
	);
	await list
		.getByRole("button", { name: "Other conversations on Sidebar design" })
		.click();
	await expect(list.getByText("Keyboard shortcuts")).toHaveCount(0);
	await list
		.getByRole("button", { name: "Other conversations on Sidebar design" })
		.click();
	await p.evaluate(() => {
		const r = window.board.rows[1];
		Object.assign(r, {
			activity: "Finished",
			section: "Your turn",
			reason: "Finished",
			since: Date.now() / 1000 - 7900,
			action: "Done",
			history: "4",
		});
		window.pages.dashboardAction = async (click) => {
			window.clicked = click;
			Object.assign(r, {
				activity: "Done",
				section: "Done recently",
				reason: "Done",
				action: "Undo",
			});
			window.board.settled[r.id] = Math.floor(Date.now() / 1000);
			return "applied";
		};
		window.publish();
	});
	const more = list.getByRole("button", { name: /1 more…/ });
	await expect(more).toBeVisible();
	await more.click();
	const older = list.getByText("Keyboard shortcuts");
	await expect(older).toBeVisible();
	await p.mouse.move(600, 100);
	await expect(older).toBeHidden();
	await more.click();
	await older.click();
	await expect(list.locator(".rail-row[aria-current=true] bdi")).toHaveText(
		"Keyboard shortcuts",
	);
	await expect(
		p.locator(".here .session-open[aria-expanded=true]"),
	).toContainText("Keyboard shortcuts");
	await expect(
		p.getByRole("button", { name: "Open in middle", exact: true }),
	).toHaveCount(0);
	await expect(
		p.locator(".chat .composer-completion .chat-completion").first(),
	).toHaveText("Mark done");
	const tools = list
		.locator(".rail-chat")
		.filter({ hasText: "Keyboard shortcuts" })
		.locator(".rail-tools");
	await older.click();
	await p.mouse.move(700, 320);
	await expect(tools).toHaveCSS("opacity", "0");
	await expect(p.locator(".here .chat .chat-completion")).toBeInViewport();
	await older.press("Tab");
	await expect(tools.locator(".chat-completion")).toBeFocused();
	await expect(tools).toHaveCSS("opacity", "1");
	await older.click();
	await older.hover();
	await expect(tools).toHaveCSS("opacity", "1");
	await p.mouse.move(700, 320);
	await expect(tools).toHaveCSS("opacity", "0");
	await older.hover();
	await p.screenshot({ path: "artifacts/sidebar-done.png" });
	await list
		.getByRole("button", { name: "Mark done Keyboard shortcuts" })
		.click();
	const done = list.getByRole("button", { name: "Recently done", exact: true });
	await expect(done).toHaveAttribute("aria-expanded", "false");
	await done.click();
	await expect(
		list.locator(".rail-section").last().locator("bdi").first(),
	).toHaveText("Keyboard shortcuts");
	assert.deepEqual(await p.evaluate(() => window.clicked), {
		id: "2",
		turn: "current",
		history: "4",
		action: "Done",
	});
	await p.evaluate(() => {
		const board = window.board;
		const row = board.rows.find((r) => r.id === "2");
		for (let i = 0; i < 10; i++) {
			const id = String(100 + i);
			board.settled[id] = board.settled["2"] - 86400 * (i + 1);
			board.rows.push({ ...row, id, name: `Earlier ${i}` });
		}
		window.publish();
	});
	const recent = list.locator(".rail-section").last().locator("bdi");
	await expect(recent).toHaveCount(3);
	await p
		.getByRole("button", { name: "All of this computer", exact: true })
		.click();
	await list.getByText("Recently done").click();
	await expect(recent).toHaveCount(10);
	await expect(recent.last()).toHaveText("Earlier 6");
	assert.deepEqual(errors, []);
});

test("restored and background chats at the same Home keep their own drafts", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1350, height: 820 },
		fixture,
		{
			reader: true,
			teams: true,
			extra: 7,
			sidebar: true,
			restored: {
				selected: "chat:b",
				tabs: [2, "chat:b"],
				history: { back: ["dashboard", 2], forward: [] },
			},
		},
	);
	const title = p.getByLabel("Node title", { exact: true });
	const selected = p.locator(".here .session-open[aria-expanded=true]");
	const draft = p.locator(".here .chat textarea");
	await expect(title).toHaveValue("Sidebar design");
	await expect(selected).toContainText("Keyboard shortcuts");
	await draft.fill("Original draft");
	await p
		.locator(".here .session-open")
		.filter({ hasText: "Approve build" })
		.click({ modifiers: ["Control"] });
	await expect(draft).toHaveValue("Original draft");
	await p.getByRole("tab", { name: "Approve build" }).click();
	await expect(title).toHaveValue("Sidebar design");
	await expect(selected).toContainText("Approve build");
	await expect(draft).toHaveValue("");
	await p
		.locator(".here .session-open")
		.filter({ hasText: "Keyboard shortcuts" })
		.click();
	await expect(draft).toHaveValue("Original draft");
	await p.getByRole("button", { name: "Back", exact: true }).click();
	await expect(p.locator('.db-row[data-id="2"] .db-name a')).toBeVisible();
	await p.getByRole("button", { name: "Forward", exact: true }).click();
	await expect(selected).toContainText("Keyboard shortcuts");
	assert.deepEqual(errors, []);
});

test("sidebar workers use their own Home and Done opens the exact chat in a narrow layout", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1340, height: 870 },
		fixture,
		{ reader: true, teams: true, extra: 7, sidebar: true },
	);
	const rail = p.locator(".conversation-rail");
	const row = (name) => rail.locator(".rail-row").filter({ hasText: name });
	const show = rail.getByRole("button", { name: /Show workers/ });
	const title = p.getByLabel("Node title", { exact: true });
	const current = rail.locator(".rail-row[aria-current=true] bdi");
	const opened = p.locator(".here .session-open[aria-expanded=true]");
	await show.click();
	await row("Layout review").press("Enter");
	await expect(title).toHaveValue("Studio");
	await expect(opened).toContainText("Layout review");
	await expect(current).toHaveText("Layout review");
	const reply = p.locator(".here .chat textarea");
	await reply.fill("Keep this with the worker");
	await row("Keyboard shortcuts").click();
	await expect(title).toHaveValue("Sidebar design");
	await expect(reply).toHaveValue("");
	await p.getByRole("button", { name: "Back", exact: true }).click();
	await expect(current).toHaveText("Layout review");
	await expect(reply).toHaveValue("Keep this with the worker");
	await p.setViewportSize({ width: 850, height: 770 });
	await rail.getByText("Recently done").click();
	await row("Old result").press("Space");
	await expect(title).toHaveValue("Sidebar design");
	await expect(opened).toContainText("Old result");
	await expect(current).toHaveText("Old result");
	await expect(reply).toBeInViewport({ ratio: 1 });
	await p.screenshot({ path: "artifacts/sidebar-home-done.png" });
	const recent = rail.getByRole("button", {
		name: "Recently done",
		exact: true,
	});
	await recent.click();
	await p.getByRole("button", { name: "Back", exact: true }).click();
	await expect(opened).toContainText("Layout review");
	await p.getByRole("button", { name: "Forward", exact: true }).click();
	await expect(opened).toContainText("Old result");
	await expect(recent).toHaveAttribute("aria-expanded", "false");
	await recent.click();
	await expect(current).toHaveText("Old result");
	// Team membership and a visit keep the worker in scope, but its Home is outside.
	await p.getByRole("button", { name: "Design only", exact: true }).click();
	await show.click();
	await row("Layout review").click();
	await expect(title).toHaveValue("Studio");
	await expect(opened).toContainText("Layout review");
	await expect(current).toHaveText("Layout review");
	await expect(p.locator(".chat textarea")).toHaveValue(
		"Keep this with the worker",
	);
	await expect(p.locator(".chat[data-middle=true]")).toHaveCount(0);
	assert.deepEqual(errors, []);
});

test("Journal groups replies and jumps to an exact message beside a live draft", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1580, height: 940 },
		fixture,
		{ reader: true },
	);
	const button = (name) => page.getByRole("button", { name, exact: true });
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	await button("Open in middle").click();
	const draft = page.getByRole("textbox", { name: "Message" });
	await draft.fill("Keep this follow-up");
	await button("Journal").click();
	await button("Messages").click();
	const journal = page.locator(".journal-pane");
	await expect(page.locator(".journal-shade")).toBeHidden();
	await expect(journal.locator(".journal-fold")).toContainText("2 messages");
	await journal.locator(".journal-fold").click();
	const target = journal
		.locator(".journal-card")
		.filter({ hasText: "Please send the paint code." });
	await target.click();
	await expect(page.locator(".read-entry:focus")).toContainText(
		"Please send the paint code.",
	);
	await expect(page.locator(".read-entry:focus")).toBeInViewport();
	await expect(journal).toBeVisible();
	await expect(draft).toHaveValue("Keep this follow-up");
	await page.screenshot({ path: "artifacts/journal-integrated.png" });
	await page.getByRole("searchbox").fill("hinges");
	await expect(journal.locator(".journal-card")).toHaveCount(1);
	await page.setViewportSize({ width: 720, height: 760 });
	await expect(page.locator(".journal-shade")).toBeVisible();
	await journal.locator(".journal-card").click();
	await expect(journal).toHaveCount(0);
	await expect(page.locator(".read-entry:focus")).toContainText(
		"The hinges are in.",
	);
	await expect(draft).toHaveValue("Keep this follow-up");
	assert.deepEqual(errors, []);
});

test("Searching older messages leaves the chat in place and reads only the selected window", async (t) => {
	const { page, errors } = await openRenderer(
		t,
		{ width: 1320, height: 820 },
		fixture,
		{ large: true },
	);
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	const chat = page.locator(".read-log");
	await expect(chat.locator('[data-moment="7999"]')).toBeInViewport();
	await page.getByRole("button", { name: "Journal", exact: true }).click();
	await page.getByRole("button", { name: "Messages", exact: true }).click();
	await page.getByRole("searchbox").fill("Section 7610.");
	const card = page.locator("button.journal-card");
	await expect(card).toHaveCount(1);
	await expect(chat.locator('[data-moment="7610"]')).toHaveCount(0);
	await card.click();
	await expect(chat.locator(".read-entry:focus")).toContainText(
		"Section 7610.",
	);
	await expect(chat.locator(".read-entry:focus")).toBeInViewport();
	assert.equal(
		await page.evaluate(
			() =>
				window.calls.filter((c) => c.around === "12" && c.item === "7610")
					.length,
		),
		1,
	);
	assert.deepEqual(errors, []);
});

test("A final provider snapshot finishes the live sentence across frames", async (t) => {
	const { page } = await openRenderer(t, { width: 1440, height: 740 }, fixture);
	const final =
		"Here is a longer ending that arrives before the last few words have painted.";
	await page.evaluate((text) => {
		window.pages.onTalk = (fn) => {
			window.news = fn;
			return () => {};
		};
		window.pages.talk = async (_, q) => {
			if (q.kind === "follow") {
				if (q.turn) window.view = q.view;
				return true;
			}
			if (q.kind !== "page") return;
			return {
				turns: [
					{
						id: "turn",
						items: window.finished
							? [
									{
										kind: "message",
										from: "agent",
										id: "reply",
										parts: [{ kind: "text", text }],
										atMs: null,
									},
								]
							: [],
					},
				],
				before: null,
				running: window.finished ? null : "turn",
				users: [],
				revision: "1",
			};
		};
	}, final);
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	await page.waitForFunction(() => window.view);
	await page.evaluate(() =>
		window.news({ view: window.view, item: "reply", delta: "Here " }),
	);
	const row = page.locator('[data-moment="reply"]');
	await expect(row).toHaveText("Here");
	await page.evaluate(() => {
		window.paints = [];
		const measure = () => {
			window.paints.push(
				document.querySelector('[data-moment="reply"]').textContent,
			);
			if (window.paints.length < 120) requestAnimationFrame(measure);
		};
		requestAnimationFrame(measure);
		window.finished = true;
		window.news({ view: window.view, refresh: true });
	});
	await expect(row).toHaveText(final);
	const paints = await page.evaluate(() => window.paints);
	assert.ok(
		paints.some((s) => s.length > 5 && s.length < final.length),
		JSON.stringify(paints),
	);
});
for (const body of ["Question 8", "Long message ".repeat(60).trim()])
	test(`Pressing Enter keeps a ${body.length} character outgoing bubble stable and quiet`, async (t) => {
		const { page } = await openRenderer(
			t,
			{ width: 1440, height: 740 },
			fixture,
		);
		await page.evaluate((body) => {
			const talk = window.pages.talk;
			window.pages.talk = async (...args) => {
				const page = await talk(...args);
				if (args[1].kind === "page") {
					page.turns[0].items[0].parts[0].text = body;
					page.users[0].texts = [body];
				}
				return page;
			};
			const act = window.pages.act;
			window.pages.act = (id, r) =>
				r.kind === "send"
					? new Promise((resolve) => {
							window.finishSend = () =>
								resolve({
									outcome: "applied",
									snapshot: {
										current: true,
										change: "1",
										draft: "",
										attempts: [],
										requests: [],
									},
								});
						})
					: act(id, r);
		}, body);
		await page.locator("#page-1").click();
		await page.locator(".session-open").first().click();
		const field = page.getByRole("textbox", { name: "Message" });
		await field.fill(body);
		const width = await page
			.locator('.read-message[data-voice="user"]')
			.evaluate((el) => el.offsetWidth);
		await field.press("Enter");
		const bubble = page.locator(".read-log .outgoing");
		await expect(bubble).toBeVisible();
		const pending = await bubble.evaluate((el) => [
			el.offsetWidth,
			el.textContent,
		]);
		assert.deepEqual(pending, [width, body]);
		await expect(bubble).toContainText("Sending");
		await page.evaluate(() => window.finishSend());
	});

test("Working with queued messages keeps Journal by the input and links old actions directly", async (t) => {
	const { page } = await openRenderer(t, { width: 1300, height: 780 }, fixture);
	await page.evaluate(() => {
		const { act, talk } = window.pages;
		window.pages.act = async (...args) => {
			const result = await act(...args);
			Object.assign(result.snapshot, {
				work: { kind: "running", turn: "8" },
				messages: [
					{ requestId: "waiting", sender: null, text: "Later please" },
				],
			});
			return result;
		};
		window.pages.seeHistory = async () => [
			...Array.from({ length: 6 }, (_, i) => ({
				history: String(i),
				at: 1798000000 + i,
				event: "Finished",
				message: "**Unneeded reply**",
				turn: String(i),
			})),
			{
				history: "7",
				at: 1798000020,
				event: "Failed",
				turn: "7",
				message: "long".repeat(60),
			},
		];
		window.pages.talk = async (_id, r) => {
			if (r.kind !== "page") return;
			const result = await talk();
			if (r.around === "7") {
				result.turns[0].id = "7";
				result.turns[0].items[1].parts[0].text = "Original failure";
			}
			return result;
		};
	});
	await page.locator("#page-1").click();
	await page.locator(".session-open").first().click();
	const toggle = page.locator(".journal-toggle");
	await expect(page.locator(".queued-followups")).toBeVisible();
	await toggle.click();
	await page.getByRole("button", { name: "Actions", exact: true }).click();
	const timeline = page.locator(".timeline");
	await expect(timeline.getByText("Failed", { exact: true })).toBeVisible();
	assert.deepEqual(
		await page.evaluate(() => {
			const area = document.querySelector(".timeline");
			return [
				area.textContent.includes("routine updates"),
				area.scrollWidth > area.clientWidth,
				document.querySelector(".journal-toggle").getBoundingClientRect().top >
					document.querySelector(".queued-followups").getBoundingClientRect()
						.top,
			];
		}),
		[false, false, true],
	);
	await timeline.getByText("Failed", { exact: true }).click();
	await expect(page.locator(".read-entry:focus")).toContainText(
		"Original failure",
	);
});

test("chat links follow the worker's own Home, respecting modifiers and space scope", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1340, height: 870 },
		fixture,
		{ reader: true, teams: true, extra: 7, sidebar: true },
	);
	await p.evaluate(() => {
		const talk = window.pages.talk;
		window.pages.talk = async (key, request) => {
			const log = await talk(key, request);
			if (key === "b" && log.turns)
				log.turns.at(-1).items[1].parts[0].text =
					"See [Layout review](rig:chat/6).";
			return log;
		};
	});
	const title = p.getByLabel("Node title", { exact: true });
	const row = p.locator(".rail-row").filter({ hasText: "Keyboard shortcuts" });
	const link = p.locator('.here a[href="#conversation/6"]');
	await row.click();
	await link.click({ modifiers: ["Control"] });
	await expect(p.getByRole("tab", { name: "Layout review" })).toHaveAttribute(
		"aria-selected",
		"false",
	);
	await expect(title).toHaveValue("Sidebar design");
	await link.click();
	await expect(title).toHaveValue("Studio");
	await expect(
		p.locator(".here .session-open[aria-expanded=true]"),
	).toContainText("Layout review");
	await p.getByRole("button", { name: "Back", exact: true }).click();
	await expect(link).toBeVisible();
	await p.getByRole("button", { name: "Design only", exact: true }).click();
	await row.click();
	await link.click();
	await expect(title).toHaveValue("Studio");
	await expect(
		p.locator(".here .session-open[aria-expanded=true]"),
	).toContainText("Layout review");
	await expect(p.locator(".chat[data-middle=true]")).toHaveCount(0);
	await p.getByRole("button", { name: "Nodes", exact: true }).click();
	await expect(p.locator(".node-title a")).toHaveText(["Sidebar design"]);
	assert.deepEqual(errors, []);
});

test("a transfer lands on its exact message at Home or in its background tab, never in Hold", async (t) => {
	const { page: p, errors } = await openRenderer(
		t,
		{ width: 1520, height: 840 },
		fixture,
		{ reader: true, homes: true, extra: 1 },
	);
	await p.evaluate(() => {
		const talk = window.pages.talk;
		window.pages.talk = async (id, request) =>
			request.kind === "transfers"
				? [
						{
							id: "mail:assignment",
							from: "b",
							to: "0",
							origin: "8",
							at: 1,
							body: "Review the paint",
							kind: "Sent to",
							received: "7",
							item: "paint",
						},
					]
				: talk(id, request);
	});
	const title = p.getByLabel("Node title", { exact: true });
	const source = p.locator(".here .read-transfer");
	const target = p.locator(".document .read-entry:focus");
	await p.locator("#page-1").click();
	const architect = p
		.locator(".here .session")
		.filter({ hasText: "Architect" });
	await architect.hover();
	await architect.getByRole("button", { name: "Hold Architect" }).click();
	await expect(p.locator(".held .read-log")).toContainText(
		"The hinges are in.",
	);
	await p
		.locator(".here .session-open")
		.filter({ hasText: "Protocol investigation" })
		.click();
	await source.click({ modifiers: ["Control"] });
	const tab = p.getByRole("tab", { name: "Architect" });
	await expect(tab).toHaveAttribute("aria-selected", "false");
	await expect(title).toHaveValue("Claude support");
	await tab.click();
	await expect(title).toHaveValue("Architecture");
	await expect(
		p.locator(".here .session-open[aria-expanded=true]"),
	).toContainText("Architect");
	await expect(target).toContainText("Please send the paint code.");
	await p.getByRole("button", { name: "Back", exact: true }).click();
	await source.click();
	await expect(title).toHaveValue("Architecture");
	await expect(p.locator(".held .chat")).toHaveCount(0);
	await expect(target).toContainText("Please send the paint code.");
	await expect(target).toBeInViewport();
	await p.screenshot({ path: "artifacts/transfer-home.png" });
	assert.deepEqual(errors, []);
});
