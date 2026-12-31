import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { serve } from "./fixture-core.mjs";
import {
	assignmentTurn,
	desktop,
	fixtureDatabase,
	fixtures,
	secondWindow,
	seedTree,
	sharedDaemon,
	sharedEditor,
	stopTrial,
	writeOnNode,
} from "./fixture-pages.mjs";

test("Working nodes keep overlapping stretches, return visits and a worker journal", async (t) => {
	const d = sharedEditor(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Sea routes", "", null],
		[2, "b", "Lamps", "", null],
		[3, "c", "Harbour", "", null],
	]);
	const rig = crypto.randomUUID(),
		worker = crypto.randomUUID(),
		letter = crypto.randomUUID();
	const turn = "019abc00-0000-7000-8000-000000000001";
	const at = Date.now() - 10000;
	for (const [key, name] of [
		[rig, "Coast guide"],
		[worker, "Survey"],
	]) {
		db.prepare(
			"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
		).run(key, key);
		db.prepare("INSERT INTO conversation_names VALUES(?,?)").run(key, name);
		db.prepare("INSERT INTO journal VALUES(?,?,0,1,?,?,?, ?,?)").run(
			key,
			key,
			turn,
			turn,
			"fixture",
			at + 2,
			key === worker
				? "The crossing takes an hour."
				: "Allow an hour for the crossing.",
		);
	}
	db.prepare(
		"INSERT INTO links(rig,node,opened,first_turn,ended,last_turn) VALUES(?,1,?,?,?,?)",
	).run(rig, at - 10, turn, at - 5, turn);
	db.prepare(
		"INSERT INTO links(rig,node,initial,opened,first_turn) VALUES(?,1,0,?,?)",
	).run(rig, at, turn);
	db.prepare("INSERT INTO see(rig,turn,phase,baseline) VALUES(?,?,?,?)").run(
		rig,
		turn,
		JSON.stringify({ Completed: Math.floor(at / 1000) }),
		turn,
	);
	db.prepare("INSERT INTO conversation_home(rig,node) VALUES(?,3),(?,2)").run(
		rig,
		worker,
	);
	const request = db.prepare("INSERT INTO team_request VALUES(?,1,?,?,?,?)");
	request.run(
		worker,
		turn,
		at + 1,
		JSON.stringify({ New: { why: "Time the ferry", name: "Survey" } }),
		"{}",
	);
	request.run(letter, turn, at + 3, "{}", "{}");
	db.prepare(
		"INSERT INTO team_mail(request,sender,recipient,created,why,words,seen) VALUES(?,1,2,?,'Confirm the start','Please check the east pier.',1)",
	).run(letter, at + 3);
	const w = await d.launch();
	const click = (name) => w.getByRole("button", { name, exact: true }).click();
	await click("All conversations");
	await w.locator(".session-open").filter({ hasText: "Coast guide" }).click();
	await click("Working nodes");
	await click("Work on Lamps");
	await expect(
		w.getByRole("button", { name: "End link to Lamps" }),
	).toBeVisible();
	const picker = w.getByRole("dialog", { name: "Working nodes" });
	await expect(picker).toBeInViewport({ ratio: 1 });
	assert.ok(
		await picker.evaluate(
			(el) =>
				Math.abs(
					el.getBoundingClientRect().x * 2 + el.offsetWidth - innerWidth,
				) < 2,
		),
	);
	await d.shot("work-nodes");
	await click("End link to Sea routes");
	await expect(
		w.getByRole("button", { name: "Work on Sea routes" }),
	).toBeVisible();
	await click("Done");
	await click("Journal");
	await click("Actions");
	const row = (kind) =>
		w.locator(".work-action summary").filter({ hasText: kind });
	await row("Started Survey").click();
	await expect(w.getByText("The crossing takes an hour.")).toBeVisible();
	await row("Told Survey").click();
	await expect(w.getByText("Please check the east pier.")).toBeVisible();
	const unknown = w
		.locator("div.work-event")
		.filter({ hasText: "Left Sea routes #1" });
	await expect(unknown).toHaveAttribute("title", /no recorded turn/);
	await expect(unknown.locator("time")).toHaveAttribute("title", /\d{4}/);
	await expect(unknown.locator(".reference > svg")).toBeVisible();
	await row("Started Survey").hover();
	await expect(
		w.getByRole("button", { name: "Open worker journal" }),
	).toBeVisible();
	await expect(w.locator(".work-line:hover .action-tools")).toHaveCSS(
		"opacity",
		"1",
	);
	await d.shot("work-journal");
	await click("Open worker journal");
	await expect(d.title()).toHaveValue("Lamps");
	await expect(w.locator(".here .journal-pane")).toContainText(
		"The crossing takes an hour.",
	);
	await click("Back");
	await expect(d.title()).toHaveValue("Harbour");
	await click("Actions");
	await d.resize(560, 520);
	await unknown.scrollIntoViewIfNeeded();
	await expect(unknown).toBeInViewport();
	await d.shot("work-narrow");
	await d.resize(1120, 760);
	await w.locator("#page-1").click();
	await expect(w.locator(".here .session-open")).toHaveCount(0);
	if (await w.locator(".older button").count())
		await w.locator(".older button").click();
	await expect(w.locator(".here .session-open .db-badge")).toBeVisible();
	await d.shot("work-older");
	await click("History");
	await w.locator(".history-journal").click();
	await expect(w.locator(".journal-detail")).toContainText(
		"Allow an hour for the crossing.",
	);
	await d.shot("work-history");
	await click("Open journal");
	await expect(d.title()).toHaveValue("Harbour");
	await expect(w.locator(".here .journal-pane")).toContainText(
		"Allow an hour for the crossing.",
	);
	await click("Back");
	await expect(d.title()).toHaveValue("Sea routes");
	if (await w.locator(".older button[aria-expanded=false]").count())
		await w.locator(".older button").click();
	await w.locator(".here .session-open").click();
	await expect(d.title()).toHaveValue("Harbour");
	await expect(w.locator(".here .journal-pane")).toBeVisible();
	await expect(unknown).toBeFocused();
	await click("Close journal");
	await click("Working nodes");
	await click("Work on Sea routes");
	await expect(
		w.getByRole("button", { name: "End link to Sea routes" }),
	).toBeVisible();
	await click("Done");
	await d.close();
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM links WHERE rig=?").get(rig).n,
		4,
	);
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM current_links WHERE rig=?").get(rig)
			.n,
		2,
	);
});

for (const count of [4, 35])
	test(`Workspaces with ${count} folders show open work first and preserve node and chat links`, async (t) => {
		const d = desktop(t);
		const db = seedTree(t, d.profile, d.database, [
			[1, "harbour", "Harbour guide", "Plan a route along the coast.", null],
			[2, "cloud", "Cloud atlas", "", null],
		]);
		const chats = [crypto.randomUUID(), crypto.randomUUID()];
		for (const [i, rig] of chats.entries()) {
			db.prepare(
				"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
			).run(rig, rig);
			db.prepare("INSERT INTO conversation_names VALUES(?,?)").run(
				rig,
				i ? "Survey" : "Coast guide",
			);
			db.prepare(
				"INSERT INTO links(rig,node,first_turn) VALUES(?,1,'019abc00-0000-7000-8000-000000000001')",
			).run(rig);
		}
		const names = [
			"routes",
			"tide-tables",
			"guide",
			"guide",
			"map",
			"print",
			"illustrations",
			"guide-index",
		];
		const roots = Array.from({ length: count }, (_, i) => {
			const repo = i % 2 ? "atlas" : "harbour";
			const path = `/projects/${repo}/${names[i] ?? `crossing-${i}`}`;
			const info = {
				repo,
				dirty: i === 0 || (i > 4 && i % 5 === 0),
				merged: i === 3 || (i > 4 && i % 2 === 0),
				branch: `topic/${path.split("/").at(-1)}`,
			};
			db.prepare("INSERT INTO folder_state VALUES(?,?,?)").run(
				path,
				Math.floor(Date.now() / 1000),
				i === 2 ? null : JSON.stringify(info),
			);
			return path;
		});
		for (const [i, key] of chats.entries()) {
			const turn = "019abc00-0000-7000-8000-000000000001";
			db.prepare("INSERT INTO folder_scan VALUES(?,?,?,1,1)").run(
				key,
				key,
				turn,
			);
			for (const path of i ? roots.slice(0, 1) : roots)
				db.prepare("INSERT INTO folder_use VALUES(?,?,?,?,?)").run(
					key,
					key,
					turn,
					path,
					path,
				);
		}
		const w = await d.launch();
		const region = w.getByRole("region", { name: "Workspaces" });
		const list = region.locator(".folder-list");
		await expect(list).toHaveCount(0);
		await region.getByRole("button", { name: "Show Workspaces" }).click();
		await expect(list.locator(".folder-row").first()).toHaveAttribute(
			"title",
			/Uncommitted/,
		);
		await expect(
			list.locator(".folder-row").filter({ hasText: "harbour / guide" }),
		).toHaveAttribute("title", /Unavailable/);
		await list.locator("summary").click();
		await expect(
			list.locator(".folder-row").filter({ hasText: "atlas / guide" }),
		).toBeVisible();
		await list.locator("summary").click();
		if (count === 35) {
			await region.locator(".rail-items").evaluate((el) => (el.scrollTop = 0));
			await region.locator(".rail-items").hover();
			await w.mouse.wheel(0, 4000);
			await expect(list.locator("summary")).toBeInViewport();
		}
		await region.locator(".rail-items").evaluate((el) => (el.scrollTop = 0));
		await w.locator("#page-1").click();
		const chip = w
			.locator(".here > .folder-chips .folder-chip")
			.filter({ hasText: "routes" });
		const chips = w.locator(".here > .folder-chips");
		await expect(chips.locator(".folder-chip").first()).toBeVisible();
		await expect(chips).not.toContainText("atlas / guide");
		const n = await chips.locator(".folder-chip").count();
		await expect(region.locator(".rail-title small")).toHaveText(String(n));
		for (const width of [1440, 900, 560]) {
			await d.resize(width, width === 560 ? 640 : 880);
			await expect(region).toBeInViewport();
			await expect
				.poll(() => w.evaluate(() => document.body.scrollWidth <= innerWidth))
				.toBe(true);
			await expect
				.poll(() => chips.evaluate((el) => el.scrollWidth <= el.clientWidth))
				.toBe(true);
			if (width === 560) {
				await w.locator("#page-1").hover();
				await expect(
					w.getByRole("button", { name: "More actions for Harbour guide" }),
				).toBeVisible();
			}
			await d.shot(`folders-${count}-${width}`);
		}
		await d.resize(1120, 760);
		if (count === 35) {
			await chips.locator(".folder-more").click();
			const popup = w.getByRole("dialog", { name: "Open workspaces" });
			await expect(popup.locator(".folder-row")).toHaveCount(n);
			await popup.locator(".folder-row").filter({ hasText: "routes" }).click();
		} else await chip.click();
		const card = w.getByRole("dialog", { name: "routes" });
		await expect(card.locator(".folder-user")).toHaveCount(2);
		await expect(card).toContainText("topic/routes");
		await expect(card).toContainText("Not merged into main");
		await d.shot("folder-card");
		await card.getByRole("button", { name: "Copy path" }).click();
		await expect(card.locator("output")).toHaveText("Copied");
		const copied = await d.evaluateHandle(({ clipboard }) =>
			clipboard.readText(),
		);
		assert.equal(await copied.jsonValue(), roots[0]);
		await w.keyboard.press("Escape");
		if (count === 35) await w.keyboard.press("Escape");
		await w.locator(".session-open").first().click();
		if (count === 35) {
			await w.locator(".chat .folder-more").click();
			await w
				.getByRole("dialog", { name: "Open workspaces" })
				.locator(".folder-row")
				.filter({ hasText: "routes" })
				.click();
		} else
			await w
				.locator(".chat .folder-chip")
				.filter({ hasText: "routes" })
				.click();
		await expect(card).toBeVisible();
		await w.keyboard.press("Escape");
		await d.close();
	});

for (const catchup of [false, true])
	test(
		catchup
			? "Workspaces finds the oldest of 13 new turns without reading unrelated history"
			: "Workspaces reads old commands only on expansion and retries only unresolved paths",
		async (t) => {
			const d = desktop(t),
				daemon = await sharedDaemon(t, d.home);
			const db = seedTree(t, d.profile, d.database, []);
			await stopTrial(d.profile, "SIGKILL");
			const rig = crypto.randomUUID(),
				id = crypto.randomUUID(),
				root = join(d.home, ".codex"),
				cwd = join(d.profile, "conversations", rig);
			mkdirSync(cwd, { recursive: true });
			const path = join(
				root,
				"sessions",
				`rollout-2026-01-02T03-04-05-${id}.jsonl`,
			);
			writeFileSync(path, "{}");
			const repo = join(d.home, "atlas"),
				second = join(d.home, "tracks");
			execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", repo], {
				env: { HOME: d.home },
			});
			mkdirSync(join(repo, "notes"));
			writeFileSync(join(repo, "notes", "todo"), "Draft");
			const turn = assignmentTurn(crypto.randomUUID(), "Read");
			turn.startedAt = 4;
			for (const dir of [join(repo, "notes"), repo, cwd, d.home, second])
				turn.items.push({
					type: "commandExecution",
					cwd: dir,
					status: "completed",
					command: "pwd",
				});
			daemon.threads.set(id, {
				id,
				sessionId: id,
				path,
				ephemeral: false,
				cwd,
				status: { type: "idle" },
				turns: [turn],
			});
			db.prepare(
				"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,?,'codex',?,?,'Local')",
			).run(rig, `conversations/${rig}`, root, id);
			if (catchup) {
				const thread = daemon.threads.get(id);
				thread.turns = [
					assignmentTurn(crypto.randomUUID(), "Baseline"),
					turn,
					...Array.from({ length: 12 }, () =>
						assignmentTurn(crypto.randomUUID(), "Another"),
					),
				];
				for (const [i, t] of thread.turns.entries()) {
					t.id = `01951395-4217-7000-8000-${String(i).padStart(12, "0")}`;
					t.startedAt = i * 2 + 1;
					t.completedAt = t.startedAt + 1;
				}
				db.prepare("INSERT INTO see(rig,turn,phase) VALUES(?,?,?)").run(
					rig,
					thread.turns[0].id,
					JSON.stringify({ Completed: 2 }),
				);
			}
			fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
			const w = await d.launch();
			await expect
				.poll(() => db.prepare("SELECT turn FROM see").get()?.turn, {
					timeout: 15000,
				})
				.toBe(daemon.threads.get(id).turns.at(-1).id);
			const reads = () =>
				daemon.calls.filter((c) => c.method === "thread/items/list").length;
			if (catchup) {
				await expect
					.poll(
						() =>
							db
								.prepare("SELECT path FROM folder_state WHERE info IS NOT NULL")
								.get()?.path,
						{ timeout: 15000 },
					)
					.toBe(repo);
				assert.equal(reads(), 13);
				await d.close();
				return;
			}
			assert.equal(reads(), 0);
			const open = w.getByRole("button", { name: "Show Workspaces" });
			await open.click();
			const row = w.locator(".folder-row").filter({ hasText: "atlas" });
			const other = w.locator(".folder-row").filter({ hasText: "tracks" });
			await expect(row).toHaveAttribute("title", /Uncommitted/);
			await expect(other).toHaveAttribute("title", /Unavailable/);
			await expect(w.locator(".folder-row")).toHaveCount(2);
			assert.equal(reads(), 1);
			await w.getByRole("button", { name: "Hide Workspaces" }).click();
			await d.close();
			await stopTrial(d.profile, "SIGKILL");
			renameSync(repo, join(d.home, "moved"));
			for (const path of [second, d.home])
				execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", path], {
					env: { HOME: d.home },
				});
			mkdirSync(repo);
			writeFileSync(join(second, "draft"), "Draft");
			fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
			const again = await d.launch();
			await again.getByRole("button", { name: "Show Workspaces" }).click();
			await expect(
				again.locator(".folder-row").filter({ hasText: "atlas" }),
			).toHaveAttribute("title", /Unavailable/);
			await expect(
				again.locator(".folder-row").filter({ hasText: "tracks" }),
			).toHaveAttribute("title", /Uncommitted/);
			assert.equal(reads(), 1);
			assert.equal(
				daemon.calls.filter((c) => c.method === "thread/resume").length,
				0,
			);
			await d.close();
		},
	);

test("node Send preserves the editor and gives Codex one first assignment", async (t) => {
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
	const win = await d.launch();
	await d.create();
	await d.title().fill("North shore");
	await win.locator("#page-1").hover();
	await win.getByRole("button", { name: "Add child to North shore" }).click();
	await expect(d.title()).toBeFocused();
	await d.title().fill("Crossing");
	await d.body().fill("Note body stays private until read");
	const words = "Check the ferry times for the morning.\nInclude Friday.";
	await win.locator(".make-conversation").click();
	const start = win.locator(".ready-chat");
	await expect(start.locator(".write-send")).toBeDisabled();
	const folder = join(d.profile, "nodes");
	mkdirSync(folder, { recursive: true });
	chmodSync(folder, 0o500);
	try {
		await writeOnNode(win, words);
		await expect(start.locator("[role=status]")).toContainText(
			"Cannot prepare the node folder",
		);
		await expect(start.locator("textarea")).toHaveValue(words);
		assert.equal(daemon.threads.size, 0);
	} finally {
		chmodSync(folder, 0o700);
	}
	await writeOnNode(win, words);
	await expect(win.locator(".here .from-home")).toHaveText("Main");
	await expect(win.locator(".here .reference bdi").first()).toHaveText(
		"Crossing",
	);
	await expect(win.locator(".started-on")).toHaveCount(0);
	await expect(d.title()).toHaveValue("Crossing");
	await expect.poll(() => queue.length, { timeout: 14000 }).toBe(1);
	assert.deepEqual(queue[0].input, [{ type: "text", text: words }]);
	const instructions = daemon.calls.find(
		(c) => c.method === "thread/resume" && c.params.developerInstructions,
	).params.developerInstructions;
	assert.ok(instructions.includes('["North shore","Crossing"]'));
	assert.ok(instructions.includes(join(d.profile, "nodes/2")));
	assert.ok(existsSync(join(d.profile, "nodes/2")));
	assert.match(instructions, /page read 2 --profile/);
	assert.doesNotMatch(JSON.stringify(daemon.calls), /Note body stays private/);
	const db = fixtureDatabase(d.database);
	const { rig } = db.prepare("SELECT rig FROM conversations").get();
	db.close();
	assert.ok(instructions.includes(rig));
	for (const method of ["thread/start", "thread/resume"]) {
		const call = daemon.calls.find(
			(c) => c.method === method && c.params.developerInstructions,
		);
		assert.ok(call.params.runtimeWorkspaceRoots, method);
		assert.deepEqual(call.params.runtimeWorkspaceRoots, [
			join(d.profile, "conversations", rig),
			join(folder, "2"),
		]);
	}
	const again = await win.evaluate((r) => window.pages.conversation(r), {
		page: 2,
		action: "write",
		key: rig,
		text: words,
		acknowledged: [],
	});
	assert.equal(again.rows.length, 1);
	assert.equal(daemon.threads.size, 1);
	assert.equal(queue.length, 1);
	await expect(win.locator(".here .activity")).toHaveText("Starting");
	await expect(win.locator(".rail-chat")).toContainText("Crossing");
	await expect(
		win.locator('.here .chat textarea[aria-label="Message"]'),
	).toHaveAttribute("placeholder", "Write to Crossing…");
	await d.shot("first-letter");
	await win.getByRole("button", { name: "Conversations", exact: true }).click();
	await expect(win.locator(".db-row[data-id='1']")).toHaveAttribute(
		"data-reason",
		"Starting",
	);
	await win.getByRole("button", { name: "Nodes", exact: true }).first().click();
	await expect(win.locator(".node-people")).toContainText("Crossing");
	await d.close();
	const againWin = await d.launch();
	await againWin.locator("#page-2").click();
	await expect(againWin.locator(".from-home")).toHaveText("Main");
	await againWin.locator(".make-conversation").click();
	await expect(againWin.locator(".main-chat option:checked")).toContainText(
		"#1",
	);
	await expect(againWin.locator(".ready-chat textarea")).toHaveValue("");
	assert.equal(queue.length, 1);
	await d.close();
});

test("a node start survives editor takeover and a lost reply", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	const a = await d.launch();
	await d.create();
	await d.title().fill("Pier");
	await d.saved();
	await a.keyboard.press("Control+Shift+n");
	const b = await secondWindow(d);
	await b.getByRole("tab", { name: "Pier", exact: true }).click();
	await a.locator(".make-conversation").click();
	await b.locator(".session-open").click();
	const take = (w) =>
		w.locator(".ready-chat").getByRole("button", { name: "Edit here" });
	const field = (w) => w.locator(".ready-chat textarea");
	const gate = Promise.withResolvers();
	daemon.holdStart = gate.resolve;
	await writeOnNode(a, "Check the schedule");
	const lose = await gate.promise;
	await expect(a.locator(".rail-chat .rail-row")).toContainText("Starting");
	await take(b).click();
	await expect(field(b)).toHaveValue("Check the schedule");
	await expect(field(b)).not.toBeEditable();
	await take(a).click();
	await expect(field(a)).not.toBeEditable();
	lose();
	await expect(a.locator(".unsent-first p")).toHaveText("Check the schedule");
	await expect(a.locator(".here")).toContainText("Codex launch uncertain");
	assert.equal(daemon.threads.size, 1);
	await d.close();
});

test("retry of a node assignment restores the original node on a fresh connection", async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const win = await d.launch();
	await d.create();
	await d.title().fill("Pier");
	const tries = [];
	daemon.add = (params, reply, drop) => {
		tries.push(params);
		if (tries.length === 1) return drop();
		reply({ queuedSubmission: { ...params, id: "restored" } });
	};
	await writeOnNode(win, "Check the schedule");
	await expect.poll(() => tries.length).toBe(1);
	await d.close();
	await stopTrial(d.profile, "SIGKILL");
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	const again = await d.launch();
	await again.locator("#page-1").click();
	if (!(await again.locator(".here .chat").count()))
		await again.locator(".here .session-open").first().click();
	const retry = again.getByRole("button", { name: "Send again" });
	await expect(retry).toBeEnabled();
	const since = daemon.calls.length;
	await retry.click();
	await again.getByRole("button", { name: "Send anyway" }).click();
	await expect.poll(() => tries.length).toBe(2);
	assert.deepEqual(tries[0].input, tries[1].input);
	assert.ok(
		daemon.calls
			.slice(since)
			.some(
				(c) =>
					c.method === "thread/resume" &&
					c.params.runtimeWorkspaceRoots?.[1] === join(d.profile, "nodes/1") &&
					c.params.developerInstructions?.includes("page read 1 --profile"),
			),
	);
	await d.close();
});

test("unsent words on a node survive closing Rig", async (t) => {
	const d = desktop(t);
	let w = await d.launch();
	await d.create();
	await d.title().fill("Island");
	const words = "The last ferry\nfrom the island";
	await w.locator(".make-conversation").click();
	await w.locator(".ready-chat textarea").fill(words);
	await d.close();
	w = await d.launch();
	await w.locator("#page-1").click();
	await expect(w.locator(".ready-chat textarea")).toHaveValue(words);
	await w.locator(".ready-chat textarea").fill("");
	await d.close();
	w = await d.launch();
	await w.locator("#page-1").click();
	await expect(w.locator(".ready-chat textarea")).toHaveValue("");
	await d.close();
});

for (const edit of [true, false])
	test(`node drafts and a surviving launch bridge (new edit ${edit})`, async (t) => {
		const d = desktop(t),
			daemon = await sharedDaemon(t, d.home);
		const gate = Promise.withResolvers();
		daemon.beforeReservation = gate.resolve;
		let w = await d.launch();
		await d.create();
		await d.title().fill("Harbour");
		const words = "Check the morning crossing";
		await writeOnNode(w, words);
		const release = await gate.promise;
		await d.crash();
		w = await d.launch();
		await w.locator("#page-1").click();
		await w.locator(".session-open").click();
		const box = w.locator(".ready-chat textarea");
		await expect(box).toHaveValue(words);
		if (edit) {
			await box.fill("Review the evening route");
			await d.close();
		}
		release();
		if (edit) {
			w = await d.launch();
			await w.locator("#page-1").click();
			if (!(await w.locator(".ready-chat").count()))
				await w.locator(".session-open").click();
			await expect(w.locator(".ready-chat textarea")).toHaveValue(
				"Review the evening route",
			);
			await writeOnNode(w, "Review the evening route");
		}
		await expect.poll(() => daemon.threads.size).toBe(1);
		await expect(w.locator(".ready-chat")).toHaveCount(0);
		const db = fixtureDatabase(d.database);
		try {
			assert.deepEqual(
				db
					.prepare("SELECT words FROM team_mail")
					.all()
					.map((r) => r.words),
				[edit ? "Review the evening route" : words],
			);
		} finally {
			db.close();
		}
		await d.close();
	});

test("node start shows a failed preflight until the first delivery", {
	timeout: 36000,
}, async (t) => {
	const d = desktop(t),
		daemon = await sharedDaemon(t, d.home);
	fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	daemon.refuseFirst = true;
	const w = await d.launch();
	await d.create();
	const words = "Verify the evening route with the new map.";
	await writeOnNode(w, words);
	const reason = "Cannot start delivery. Rig will retry";
	await expect(w.locator(".here .activity")).toHaveText(reason);
	await expect(w.locator(".rail-chat button.rail-row").last()).toHaveAttribute(
		"title",
		/Cannot start delivery/,
	);
	const open = (name) =>
		w.getByRole("button", { name, exact: true }).first().click();
	await open("Conversations");
	const row = w.locator(".db-row[data-id='1']");
	await expect(row).toHaveAttribute("data-section", "Your turn");
	await expect(row).toContainText(words);
	await open("Nodes");
	await expect(w.locator(".node-people")).toContainText(reason);
	await open("Conversations");
	const adds = [];
	daemon.add = (params, reply) => {
		adds.push(params);
		const thread = daemon.threads.get(params.threadId);
		thread.turns.push({
			...assignmentTurn(params.clientUserMessageId, words),
			status: "inProgress",
			completedAt: null,
		});
		thread.status = { type: "active", activeFlags: [] };
		reply({ queuedSubmission: { ...params, id: "accepted" } });
		daemon.changed(thread);
	};
	daemon.refuseFirst = false;
	daemon.changed([...daemon.threads.values()][0]);
	await expect(row).toHaveAttribute("data-reason", "Working", {
		timeout: 16000,
	});
	assert.equal(adds.length, 1);
	assert.equal(adds[0].input[0].text, words);
	await d.close();
});

test("History interleaves linked journal entries once across revision pages", async (t) => {
	const d = sharedEditor(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Sea routes", "Today", null],
	]);
	const rig = crypto.randomUUID();
	db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
	).run(rig, rig);
	db.prepare("INSERT INTO conversation_names VALUES(?,?)").run(
		rig,
		"Ferry log",
	);
	const at = Date.UTC(2026, 10, 1);
	db.prepare(
		"UPDATE pages SET revision=52,edited=?,reason='Latest' WHERE id=1",
	).run(at + 52000);
	const insert = db.prepare(
		"INSERT INTO page_versions(page,revision,title,body,author,edited,operation,reason) VALUES(1,?,'Sea routes',?,'You',?,'edit',?)",
	);
	for (let i = 1; i < 52; i++)
		insert.run(i, `Old note ${i}`, at + i * 1000, `Edit ${i}`);
	for (const stop of [1, 2, 3]) {
		db.prepare("INSERT INTO journal VALUES(?,?,?,?,?,?,?,?,?)").run(
			rig,
			rig,
			stop - 1,
			stop,
			`turn-${stop}`,
			`turn-${stop}`,
			"fixture",
			at + [0, 1500, 51500, 51700][stop],
			`Report ${stop}`,
		);
		if (stop !== 3)
			db.prepare("INSERT INTO journal_pages VALUES(1,?,?)").run(rig, stop);
	}
	db.prepare(
		"INSERT INTO links(rig,node,opened,first_turn,ended,last_turn) VALUES(?,1,?,'turn-2',?,'turn-2')",
	).run(rig, at, at + 52000);
	const w = await d.launch();
	await w.locator("#page-1").click();
	const btn = (name) => w.getByRole("button", { name, exact: true });
	await btn("History").click();
	const rows = w.locator(".history-list button");
	await expect(rows.nth(0)).toContainText("Latest");
	await expect(rows.nth(1)).toContainText("Report 2");
	await expect(rows.nth(2)).toContainText("Edit 51");
	await expect(w.locator(".history-journal")).toHaveCount(2);
	await rows.nth(1).click();
	await expect(w.locator(".journal-detail")).toContainText("Report 2");
	await expect(btn("Bring back")).toHaveCount(0);
	await btn("Earlier versions").click();
	await expect(rows).toHaveCount(54);
	await expect(rows.nth(51)).toContainText("Edit 2");
	await expect(rows.nth(52)).toContainText("Report 1");
	await expect(rows.last()).toContainText("Edit 1");
	await rows.last().click();
	await expect(w.locator(".history-diff")).toContainText("Old note 1");
	await rows.nth(1).click();
	await d.shot("combined-history");
	await btn("Open journal").click();
	await expect(w.locator(".page-history")).toHaveCount(0);
	await expect(w.locator(".journal")).toContainText("Report 2");
	await d.close();
});

test("Node Git separates local edits and branch work and rejects unrelated nodes", async (t) => {
	const d = desktop(t);
	const db = seedTree(t, d.profile, d.database, [
		[1, "guide", "Coastal walks", "Trail notes", null],
		[2, "tides", "Tides", "", null],
	]);
	const rig = crypto.randomUUID(),
		turn = "019abc00-0000-7000-8000-000000000001";
	const path = join(d.home, "coastal-guide");
	mkdirSync(path);
	function git(...args) {
		execFileSync(
			"/usr/bin/git",
			[
				"-c",
				"user.name=Fixture",
				"-c",
				"user.email=test@example.invalid",
				...args,
			],
			{ cwd: path, env: { HOME: d.home } },
		);
	}
	git("init", "-q", "-b", "main");
	git("commit", "--allow-empty", "-qm", "Base");
	git("switch", "-qc", "coast-path");
	writeFileSync(join(path, "route.md"), "Start at the harbour.\n");
	git("add", "route.md");
	git("commit", "-qm", "Add directions");
	writeFileSync(
		join(path, "route.md"),
		"Start at the harbour.\nFollow the cliffs to the lighthouse.\n",
	);
	writeFileSync(join(path, "map.txt"), "draft");
	db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
	).run(rig, rig);
	db.prepare("INSERT INTO links(rig,node,first_turn) VALUES(?,1,?)").run(
		rig,
		turn,
	);
	db.prepare("INSERT INTO folder_scan VALUES(?,?,?,1,1)").run(rig, rig, turn);
	db.prepare("INSERT INTO folder_state VALUES(?,?,?)").run(
		path,
		Math.floor(Date.now() / 1000),
		JSON.stringify({
			branch: "coast-path",
			repo: "coastal-guide",
			dirty: true,
			merged: false,
		}),
	);
	db.prepare("INSERT INTO folder_use VALUES(?,?,?,?,?)").run(
		rig,
		rig,
		turn,
		path,
		path,
	);
	const w = await d.launch(d.profile, undefined, [1500, 900]);
	await w.locator("#page-1").click();
	const button = (name) => w.getByRole("button", { name, exact: true });
	await button("Show files").click();
	await button("Git").click();
	const panel = w.locator(".node-git");
	await expect(panel).toContainText("map.txt");
	await panel.getByText("route.md", { exact: true }).click();
	await expect(panel.locator("pre")).toContainText("+Follow the cliffs");
	if (process.env.RIG_GIT_PREVIEW)
		await w.screenshot({ path: process.env.RIG_GIT_PREVIEW });
	await button("Commits since main").click();
	await expect(panel).not.toContainText("map.txt");
	await panel.getByText("route.md", { exact: true }).click();
	await expect(panel.locator("pre")).toContainText("+Start at the harbour");
	await expect(panel.locator("pre")).not.toContainText("cliffs");
	await panel.getByRole("button", { name: "Refresh" }).click();
	await expect(panel.locator("pre")).toContainText("+Start at the harbour");
	await assert.rejects(
		w.evaluate(
			(checkout) =>
				window.pages.nodeGit({
					node: 2,
					checkout,
					committed: false,
					file: null,
				}),
			path,
		),
	);
	await button("Note").click();
	await expect(d.body()).toContainText("Trail notes");
	await d.close();
});
