import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach } from "node:test";
import { promisify } from "node:util";
import { _electron, expect } from "@playwright/test";
import { serve, status } from "./fixture-core.mjs";
import { exitFixture } from "./fixture-exit.mjs";

function savedTabs(db) {
	const { tabs, selected, collapsed } = JSON.parse(
		db.prepare("SELECT layout FROM frame").get().layout,
	);
	return { tabs, selected, collapsed };
}

// Fixture reads and setup can overlap an editor commit. Wait through a
// short SQLite lock without changing the application's own busy deadline.
function fixtureDatabase(path) {
	return new DatabaseSync(path, { timeout: 1000 });
}

function childOf(pid, name = "rig-core") {
	return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
		.trim()
		.split(" ")
		.map(Number)
		.find(
			(id) =>
				id &&
				existsSync(`/proc/${id}/comm`) &&
				readFileSync(`/proc/${id}/comm`, "utf8").trim() === name &&
				(name === "rig" ||
					readFileSync(`/proc/${id}/cmdline`, "utf8").split("\0")[1] ===
						"serve"),
		);
}

// A writer backing off on a SQLite lock occupies a blocking pool thread.
async function waitingForLock(pid) {
	await expect
		.poll(
			() => {
				const tasks = `/proc/${pid}/task`;
				return readdirSync(tasks).some((id) => {
					try {
						return readFileSync(join(tasks, id, "wchan"), "utf8").includes(
							"nanosleep",
						);
					} catch {
						return false;
					}
				});
			},
			{ intervals: [10, 20, 40], timeout: 2500 },
		)
		.toBe(true);
}

const fixtures = new Map();

function trial(profile, home, env) {
	if (!fixtures.has(profile) && !status(profile))
		fixtures.set(profile, serve(profile, { HOME: home, ...env }));
	return fixtures.get(profile);
}

async function stopTrial(profile, signal) {
	const service = fixtures.get(profile);
	fixtures.delete(profile);
	if (service) await service.stop(signal);
}

afterEach(async () => {
	for (const profile of fixtures.keys()) await stopTrial(profile, "SIGKILL");
});

// A cold start always shows Conversations. Reopen a restored tab as a user would.
async function reopenTab(win, index = 0) {
	await expect(win.locator(".see-dashboard")).toBeVisible();
	await win.getByRole("tab").nth(index).click();
	return win;
}

let worker;
async function discardWorker() {
	const old = worker;
	worker = undefined;
	if (!old) return;
	await exitFixture(old.app);
	rmSync(old.home, { recursive: true, force: true });
}
after(discardWorker);

// Only opt in single-window editor scenarios. Keep the real Electron lock
// for the file, but never reuse a renderer, database or Core process.
function sharedEditor(t) {
	worker ??= { home: mkdtempSync(join(tmpdir(), "rig-editor-")), uses: 0 };
	assert(!worker.busy, "Concurrent editor fixtures");
	worker.busy = true;
	return desktop(t, "desktop/fixture-editor.cjs", worker);
}

function desktop(t, main = "desktop/main.cjs", host) {
	const home = host?.home ?? mkdtempSync(join(tmpdir(), "rig-editor-"));
	const profile = join(home, "profile");
	const database = join(profile, "pages.sqlite");
	mkdirSync("artifacts", { recursive: true });
	const artifacts = mkdtempSync(resolve("artifacts/desktop-"));
	console.log(artifacts);
	let app,
		win,
		finished = false;
	t.after(async () => {
		if (app && app.process().exitCode === null) {
			await win
				?.screenshot({ path: join(artifacts, "failure.png"), timeout: 2000 })
				.catch(() => {});
			if (!host) await exitFixture(app);
		}
		if (!host) return rmSync(home, { recursive: true, force: true });
		await stopTrial(profile, "SIGKILL");
		if (!finished || t.error || ++host.uses >= 8) return discardWorker();
		for (const file of readdirSync(profile)) {
			if (
				!["SingletonLock", "SingletonSocket", "SingletonCookie"].includes(file)
			)
				rmSync(join(profile, file), { recursive: true, force: true });
		}
		host.busy = false;
	});
	async function launch(
		dir = profile,
		dataHome,
		size = [1120, 760],
		start = true,
	) {
		if (host)
			assert(
				!app && !finished && dir === profile && start && !dataHome,
				"Use desktop() for relaunch or custom profiles",
			);
		if (start) trial(dir ?? join(dataHome, "rig"), home);
		if (host?.app) {
			app = host.app;
			[win] = await Promise.all([
				app.waitForEvent("window", { timeout: 5000 }),
				app.evaluate(() => globalThis.nextEditor()),
			]);
		} else {
			app = await _electron.launch({
				executablePath: resolve("node_modules/electron/dist/electron"),
				args: ["--ozone-platform=headless", "--disable-gpu", main],
				env: {
					HOME: home,
					PATH: process.env.PATH,
					RIG_PROFILE_DIR: dir ?? undefined,
					XDG_DATA_HOME: dataHome,
				},
				chromiumSandbox: true,
				timeout: 10000,
			});
			if (host) host.app = app;
			win = await app.firstWindow({ timeout: 5000 });
		}
		win.setDefaultTimeout(4000);
		await resize(...size);
		win.on("pageerror", console.error);
		return win;
	}
	const pid = () => status(profile);
	const requestClose = () =>
		app.evaluate(({ BrowserWindow }) => {
			BrowserWindow.getAllWindows()[0].close();
		});
	async function close(quit = false) {
		if (host) {
			assert.equal(quit, false);
			await requestClose();
			await Promise.race([
				app.evaluate(() => globalThis.editorClosed),
				once(AbortSignal.timeout(6000), "abort").then(() =>
					assert.fail("Editor did not drain"),
				),
			]);
			// Playwright receives the window removal separately from Electron’s drain.
			await expect.poll(() => app.windows().length).toBe(0);
			finished = true;
			app = undefined;
			return;
		}
		const exited = once(app.process(), "exit", {
			signal: AbortSignal.timeout(6000),
		});
		if (typeof quit === "function") quit();
		else if (quit) await app.evaluate(({ app }) => app.quit());
		else await requestClose();
		assert.deepEqual(await exited, [0, null]);
		app = undefined;
	}
	const title = () => win.getByRole("textbox", { name: "Node title" });
	const body = () => win.getByRole("textbox", { name: "Markdown" });
	const rows = () => win.getByRole("navigation").locator("button.page");
	const clickNewNode = () =>
		win.getByRole("button", { name: "New node" }).first().click();
	const create = async () => {
		await clickNewNode();
		await expect(title()).toBeFocused();
	};
	// Playwright's default assertion backoff can sleep past the 300 ms autosave.
	const saved = () =>
		expect
			.poll(() => win.locator("footer output").allTextContents(), {
				intervals: [50],
			})
			.toEqual(["Saved"]);
	const retry = () => win.getByRole("button", { name: "Retry" }).click();
	const shot = (name) =>
		win.screenshot({ path: join(artifacts, `${name}.png`), timeout: 10000 });
	async function resize(width, height) {
		await app.evaluate(
			({ BrowserWindow }, size) =>
				BrowserWindow.getAllWindows()[0].setSize(...size),
			[width, height],
		);
		await expect
			.poll(() => win.evaluate(() => [innerWidth, innerHeight]))
			.toEqual([width, height]);
	}
	return {
		home,
		database,
		profile,
		launch,
		close,
		pid,
		electronPid: () => app.process().pid,
		windows: () => app.windows(),
		nextWindow: () => app.waitForEvent("window", { timeout: 5000 }),
		native: (page) => app.browserWindow(page),
		windowShot: (w, name) =>
			w.screenshot({ path: join(artifacts, `${name}.png`) }),
		async crash() {
			const child = app.process();
			const exited = once(child, "exit", { signal: AbortSignal.timeout(6000) });
			child.kill("SIGKILL");
			await exited;
			app = undefined;
		},
		evaluateHandle: (fn) => app.evaluateHandle(fn),
		requestClose,
		probe: (instance) =>
			JSON.parse(
				execFileSync(
					"/usr/bin/python3",
					[
						"-I",
						"desktop/control.py",
						profile,
						String(app.process().pid),
						JSON.stringify({
							op: instance ? "close" : "probe",
							instance,
							profile,
							release: process.cwd(),
						}),
					],
					{ encoding: "utf8" },
				),
			),
		interrupt: () => app.process().kill("SIGINT"),
		title,
		body,
		rows,
		create,
		clickNewNode,
		saved,
		retry,
		shot,
		resize,
	};
}

function desktopCheckout(t) {
	const checkout = mkdtempSync(join(tmpdir(), "rig-checkout-"));
	t.after(() => rmSync(checkout, { recursive: true, force: true }));
	// These checkouts patch individual preload and main modules. Keep the
	// nested app modules and their installed dependencies available too.
	symlinkSync(resolve("node_modules"), join(checkout, "node_modules"));
	for (const file of readdirSync("desktop", { recursive: true })) {
		if (
			file !== "rig.png" &&
			(!file.endsWith(".cjs") ||
				file.startsWith("fixture-") ||
				file === "apps/start.cjs")
		)
			continue;
		mkdirSync(dirname(join(checkout, "desktop", file)), { recursive: true });
		copyFileSync(join("desktop", file), join(checkout, "desktop", file));
	}
	return checkout;
}

function seedTree(t, profile, database, pages) {
	mkdirSync(profile, { recursive: true, mode: 0o700 });
	fixtureRequest(dirname(profile), database, { op: "list" });
	const db = fixtureDatabase(database);
	t.after(() => db.close());
	const insert = db.prepare(
		"INSERT INTO pages (id,token,title,body,parent_id,position,deleted) VALUES (?,?,?,?,?,?,?)",
	);
	for (const [
		id,
		token,
		title,
		body,
		parent,
		position = id,
		deleted = null,
	] of pages)
		insert.run(id, token, title, body, parent, position, deleted);
	return db;
}

async function confirmDelete(win) {
	await win
		.getByRole("dialog", { name: "Confirm deletion" })
		.getByRole("button", { name: "Delete", exact: true })
		.click();
}

function account(home) {
	const bin = join(home, ".local/bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "claude"),
		`#!/bin/sh
IFS= read -r request || exit 1
echo '{"response":{"request_id":"catalog","response":{"models":[{"value":"opus","displayName":"Opus","supportedEffortLevels":["medium","high"]}]}}}'
`,
		{ mode: 0o700 },
	);
	const exe = join(bin, "ccam");
	copyFileSync("desktop/fixture-ccam.cjs", exe);
	chmodSync(exe, 0o700);
	for (const name of ["personal", "other"]) mkdirSync(join(home, name));
	const inventory = () =>
		JSON.parse(readFileSync(join(home, "inventory.json"), "utf8"));
	const flag = (name, on = true) =>
		on ? writeFileSync(join(home, name), "") : rmSync(join(home, name));
	return { inventory, flag };
}

// Use the pinned Playwright bundle's ws server over a private Unix socket.
async function sharedDaemon(t, home) {
	const root = join(home, ".codex");
	const control = join(root, "app-server-control");
	const sessions = join(root, "sessions");
	mkdirSync(sessions, { recursive: true });
	mkdirSync(control, { recursive: true });
	const http = createServer();
	const { wsServer: Server } = createRequire(import.meta.url)(
		"playwright-core/lib/utilsBundle",
	);
	const server = new Server({ server: http });
	const threads = new Map();
	const calls = [];
	const fixture = {
		threads,
		calls,
		fault: "",
		notify(method, params) {
			for (const socket of server.clients)
				socket.send(JSON.stringify({ method, params }));
		},
		changed(thread) {
			for (const socket of server.clients)
				socket.send(
					JSON.stringify({
						method: "thread/status/changed",
						params: { threadId: thread.id, status: thread.status },
					}),
				);
		},
	};
	server.on("connection", (socket) => {
		let observer = false,
			metadataReads = 0;
		socket.on("message", (bytes) => {
			const { id, method, params } = JSON.parse(bytes);
			if (method === "thread/read") observer = !("includeTurns" in params);
			calls.push({ method, params, observer });
			const send = (result) => socket.send(JSON.stringify({ id, result }));
			switch (method) {
				case "initialize":
					return send({ codexHome: fixture.fault === "home" ? home : root });
				case "initialized":
					return;
				case "model/list":
					return send({
						data: [
							{
								model: fixture.model ?? "gpt-test",
								displayName: "GPT Test",
								defaultReasoningEffort: "medium",
								isDefault: true,
								supportedReasoningEfforts: [
									{ reasoningEffort: "medium" },
									{ reasoningEffort: "high" },
								],
							},
						],
					});
				case "thread/settings/update":
					return send({});
				case "thread/list":
					return send({ data: [...threads.values()], nextCursor: null });
				case "config/read":
					if (!params.cwd && fixture.accountEffort)
						return send({
							config: {
								model: "gpt-test",
								model_reasoning_effort: fixture.accountEffort,
							},
						});
					if (params.cwd && fixture.beforeReservation) {
						const resolve = fixture.beforeReservation;
						fixture.beforeReservation = undefined;
						return resolve(() =>
							send({ config: { developer_instructions: null } }),
						);
					}
					return send({
						config:
							fixture.fault === "config"
								? {}
								: { developer_instructions: null },
					});
				case "thread/fork":
					return fixture.fork(params, send);
				case "thread/start": {
					const threadId = crypto.randomUUID();
					const thread = {
						model: "gpt-test",
						id: threadId,
						sessionId: threadId,
						path: join(
							sessions,
							`rollout-2026-01-02T03-04-05-${threadId}.jsonl`,
						),
						preview: "",
						turns: [],
						ephemeral: false,
						cwd: params.cwd,
						status: { type: "idle" },
					};
					threads.set(threadId, thread);
					if (fixture.holdStart)
						return fixture.holdStart(() => socket.terminate());
					if (fixture.fault === "lost") return socket.terminate();
					if (fixture.fault === "stall") return;
					socket.send(
						JSON.stringify({ method: "thread/started", params: { thread } }),
					);
					return send({ thread });
				}
				case "thread/name/set":
					threads.get(params.threadId).name = params.name;
					if (fixture.fault === "lost-name") return socket.terminate();
					return send({});
				case "thread/goal/get":
					return send({ goal: threads.get(params.threadId)?.goal ?? null });
				case "thread/goal/set": {
					const thread = threads.get(params.threadId);
					assert.equal(params.origin, "user");
					assert.equal(params.status, "active");
					thread.goal = { ...thread.goal, status: "active" };
					fixture.changed(thread);
					return send({ goal: thread.goal });
				}
				case "thread/turns/list": {
					if (params.limit === 1) {
						assert.ok(["summary", "notLoaded"].includes(params.itemsView));
						assert.equal(params.sortDirection, "desc");
					}
					const thread = threads.get(params.threadId);
					const offset = Number(params.cursor ?? 0);
					const turns = thread.turns.toReversed();
					const data = turns.slice(offset, offset + params.limit).map((t) => {
						const { items, ...header } = t;
						return params.itemsView === "notLoaded" ? header : t;
					});
					const next = offset + data.length;
					const result = {
						data,
						nextCursor: next < turns.length ? String(next) : null,
					};
					if (
						params.limit !== 1 &&
						params.itemsView === "notLoaded" &&
						fixture.hold === thread.id
					) {
						const previous = fixture.release;
						fixture.release = () => {
							previous?.();
							send(result);
						};
						return;
					}
					return send(result);
				}
				case "thread/backgroundTerminals/list":
					return send({ data: [], nextCursor: null });
				case "thread/images/read":
					return fixture.image(params, send);
				case "thread/items/read":
				case "thread/items/list": {
					if (
						typeof params.deferOutput === "boolean" ||
						fixture.rejectItems?.(params)
					) {
						return socket.send(
							JSON.stringify({
								id,
								error: { code: -32602, message: "Invalid thread item options" },
							}),
						);
					}
					if (params.itemIds && !params.deferOutput) {
						fixture.details.push(() => send({ data: [] }));
						return;
					}
					fixture.beforeItems?.(params);
					const items = threads
						.get(params.threadId)
						.turns.filter((t) => !params.turnId || t.id === params.turnId)
						.flatMap((t) =>
							t.items.map((item, i) => ({
								turnId: t.id,
								item: { id: String(i), ...item },
							})),
						);
					if (params.itemIds)
						return send({
							data: items.filter((entry) =>
								params.itemIds.includes(entry.item.id),
							),
						});
					if (params.sortDirection === "desc") items.reverse();
					const start =
							params.cursor?.type === "item"
								? items.findIndex((v) => v.item.id === params.cursor.itemId) + 1
								: Number(params.cursor ?? 0),
						end = start + params.limit;
					const reply = () =>
						send({
							data: items.slice(start, end),
							nextCursor: end < items.length ? String(end) : null,
						});
					if (!params.turnId && fixture.holdProof) return;
					return reply();
				}
				case "thread/resume":
					if (fixture.refuseFirst && params.developerInstructions)
						return socket.send(
							JSON.stringify({
								id,
								error: { code: -32600, message: "Cannot resume" },
							}),
						);
					if (fixture.stallResume) {
						socket.once("close", () => {
							fixture.left = true;
						});
						return;
					}
					return send({ thread: threads.get(params.threadId) });

				case "thread/queue/list":
					return send({ data: fixture.queue ?? [], nextCursor: null });
				case "thread/queue/delete": {
					const queue = fixture.queue;
					fixture.queue = queue.filter(
						(entry) => entry.id !== params.queuedSubmissionId,
					);
					if (fixture.loseDelete) return socket.terminate();
					return send({ deleted: fixture.queue.length !== queue.length });
				}
				case "turn/steer":
					return fixture.steer(
						params,
						send,
						() =>
							socket.send(
								JSON.stringify({
									id,
									error: { code: -32600, message: "no active turn to steer" },
								}),
							),
						() => socket.terminate(),
					);
				case "turn/start":
					return fixture.start(params, send);
				case "thread/queue/add":
					return fixture.add(params, send, () => socket.terminate());
				case "thread/read": {
					const thread = { ...threads.get(params.threadId) };
					if (observer && fixture.holdSee) {
						fixture.releaseSee = () => send({ thread });
						return;
					}
					if (
						!observer &&
						!params.includeTurns &&
						++metadataReads === 2 &&
						fixture.holdStatus
					) {
						fixture.status = () => send({ thread });
						socket.once("close", () => {
							fixture.left = true;
						});
						return;
					}
					if (
						!observer &&
						!params.includeTurns &&
						fixture.onMetadata?.(thread, send)
					)
						return;
					if (params.includeTurns) {
						if (fixture.hold === thread.id) {
							fixture.release = () => send({ thread });
							return;
						}
						if (fixture.fault === "stall-history") return;
						if (fixture.fault !== "missing")
							writeFileSync(thread.path, JSON.stringify({ id: thread.id }));
					}
					if (fixture.fault === "id")
						thread.id = thread.sessionId = crypto.randomUUID();
					return send({ thread });
				}
				default:
					assert.fail(method);
			}
		});
	});
	http.listen(join(control, "app-server-control.sock"));
	await once(http, "listening");
	t.after(() => {
		for (const client of server.clients) client.terminate();
		server.close();
		http.close();
	});
	return fixture;
}

function assignmentTurn(clientId, text) {
	return {
		id: crypto.randomUUID().replace(/^(.{14})./, "$17"),
		completedAt: 15,
		status: "completed",
		items: [
			{ type: "userMessage", clientId, content: [{ type: "text", text }] },
		],
	};
}

function receiptGate(home) {
	const gate = join(home, "cut");
	const fixture = join(home, "cut.so");
	execFileSync("cc", [
		"-shared",
		"-fPIC",
		"desktop/cut-receipt.c",
		"-o",
		fixture,
	]);
	return { LD_PRELOAD: fixture, CUT_RECEIPT: gate };
}

async function stopped(pid, timeout) {
	await expect
		.poll(() => readFileSync(`/proc/${pid}/status`, "utf8"), {
			timeout,
			intervals: [10, 20, 40],
		})
		.toMatch(/State:\s+T/);
}

// Existing sessions for tests of reading, attachments and drafts. Use the
// same bridge as All without injecting an initial turn into fixture history.
async function seedChat(win, provider = "codex", inspect = () => {}) {
	const page = Number(
		(await win.locator(".node-path .copy-number").first().textContent()).slice(
			1,
		),
	);
	const plan = await win.evaluate(
		(request) => window.pages.conversation(request),
		{ page, action: "preview", provider },
	);
	assert.ok(plan.key, plan.message);
	inspect(plan);
	const result = await win.evaluate(
		(request) => window.pages.conversation(request),
		{ page, action: "start", key: plan.key, acknowledged: [] },
	);
	return { ...result, cwd: plan.cwd };
}

async function writeOnNode(win, words) {
	if (!(await win.locator(".ready-chat").count()))
		await win.locator(".make-conversation").click();
	const field = win.locator(".ready-chat textarea");
	await field.fill(words);
	await expect(win.locator(".ready-chat .write-send")).toBeEnabled();
	await field.press("Enter");
}

async function rowAction(win, index, name = "Check") {
	const menu =
		typeof index === "number"
			? win.locator(".here .session-more").nth(index)
			: win
					.locator(".here")
					.getByRole("group", { name: index, exact: true })
					.locator(".session-more");
	await menu.click();
	await win
		.getByRole("dialog")
		.getByRole("button", { name, exact: true })
		.click();
}

async function plannedFolder(win, profile) {
	const path = await win.locator(".folder-path").textContent();
	assert.equal(dirname(path), join(profile, "conversations"));
	assert.match(path, /\/[a-f0-9-]{36}$/);
	assert.ok(!existsSync(path));
	return path;
}

async function inspectPendingLaunch(win) {
	const board = win.locator(".see-dashboard");
	const check = board.getByRole("button", {
		name: "Check in All conversations",
	});
	await expect(check).toBeVisible();
	await expect(board).not.toContainText(
		/No conversations yet|Nothing needs you/,
	);
	await check.click();
	await expect(
		win.locator(".session").filter({ hasText: "Uncertain" }),
	).toHaveCount(1);
}

// Open can spend the conversation command's 12-second budget checking a
// missing helper. Wait for the actual outcome past that deadline.
async function expectUnverifiedAttachment(win) {
	await expect(win.getByText(/Attachment unverified/)).toBeVisible({
		timeout: 13_000,
	});
}

function fixtureRequest(home, database, op) {
	const profile = dirname(database);
	trial(profile, home);
	const cli = (args, input = "") =>
		JSON.parse(
			execFileSync(
				"target/debug/rig",
				["page", ...args.map(String), "--profile", profile],
				{ input, env: { HOME: home }, stdio: ["pipe", "pipe", "pipe"] },
			),
		);
	switch (op.op) {
		case "create":
			return {
				page: cli(["create", ...(op.parent ? ["--parent", op.parent] : [])]),
			};
		case "list":
			return { tree: cli(["tree"]) };
		case "save": {
			const { id, title, body, revision } = op.page;
			return cli(
				[
					"write",
					id,
					"--title",
					title,
					"--revision",
					revision ?? cli(["read", id]).revision,
				],
				body,
			);
		}
		case "change": {
			const { kind, id, roots } = op.change;
			const tree = cli([
				kind,
				id ?? roots[0],
				"--tree-version",
				op.treeVersion,
			]);
			return { status: "changed", tree };
		}
	}
	return JSON.parse(
		execFileSync("target/debug/rig-core", ["bridge", database], {
			input: JSON.stringify({ id: 1, ...op }),
			env: { HOME: home, PATH: "/usr/bin" },
			stdio: ["pipe", "pipe", "pipe"],
		}),
	).value;
}

function nameConversations(database, name) {
	const db = fixtureDatabase(database);

	db.prepare(
		"INSERT INTO conversation_names SELECT rig,? FROM conversations",
	).run(name);
	return db;
}

async function busyConversation(t, accountEffort) {
	const d = desktop(t);
	const daemon = await sharedDaemon(t, d.home);
	daemon.accountEffort = accountEffort;
	const start = () =>
		fixtures.set(d.profile, serve(d.profile, { HOME: d.home }, false));
	start();
	const win = await d.launch();
	const button = (name) => win.getByRole("button", { name, exact: true });
	// Prepare paused delivery through the same bridge as the dashboard.
	await win.locator("[data-pages-loaded=true]").waitFor();
	assert.equal(
		await win.evaluate(() => window.pages.pauseWakes(true)),
		"applied",
	);
	await d.create();
	await seedChat(win, "codex");
	await expect(win.locator(".session-open")).toBeVisible();
	const [thread] = daemon.threads.values();
	const turn = assignmentTurn(crypto.randomUUID(), "Work in progress");
	turn.id = "01951395-4217-7000-8000-0123456789ab";
	thread.turns = [{ ...turn, status: "inProgress", completedAt: null }];
	thread.status = { type: "active", activeFlags: [] };
	daemon.changed(thread);
	await win.locator(".session-open").click();
	await expect(button("Stop reply")).toBeVisible();
	const field = win.getByRole("textbox", { name: "Message" });
	async function later(words) {
		await field.fill(words);
		await button("Queue message").click();
		await expect(field).toHaveValue("");
		await expect(
			win
				.locator(".outgoing")
				.filter({ hasText: words.slice(0, 12) })
				.locator(".remove-queued"),
		).toBeVisible();
	}
	function end(change = {}) {
		thread.turns = [{ ...turn, ...change }];
		thread.status = { type: "idle" };
		daemon.changed(thread);
	}
	return { d, win, daemon, start, later, end, field };
}

async function askPerson({ d, daemon }, text) {
	const [actor] = daemon.threads.values();
	const request = crypto.randomUUID();
	await promisify(execFile)(
		resolve("target/debug/rig"),
		[
			"conversation",
			"send",
			"user",
			text,
			"--why",
			"Route",
			"--request-id",
			request,
			"--profile",
			d.profile,
		],
		{
			cwd: actor.cwd,
			env: {
				HOME: d.home,
				CODEX_SESSION_ID: actor.id,
				CODEX_THREAD_ID: actor.id,
			},
			timeout: 5000,
		},
	);
	return request;
}

async function openQuestions({ win, d }) {
	await win
		.getByRole("button", { name: "Conversations", exact: true })
		.first()
		.click();
	await win.keyboard.press("Control+Shift+n");
	return secondWindow(d);
}

const question = (w, id) => w.locator(`.letter[data-request="${id}"]`);

async function dispatchFixture(t) {
	const home = mkdtempSync(join(tmpdir(), "r"));
	const profile = join(home, "profile");
	const database = join(profile, "pages.sqlite");
	mkdirSync(profile);
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const daemon = await sharedDaemon(t, home);
	fixtureRequest(home, database, { op: "create", token: "page" });
	let pid;
	function invoke(args, source, write) {
		return new Promise((ok, reject) => {
			const env = { HOME: home };
			if (source)
				Object.assign(env, {
					CODEX_SESSION_ID: source.id,
					CODEX_THREAD_ID: source.id,
				});
			const child = execFile(
				resolve("target/debug/rig"),
				["conversation", ...args],
				{ env, cwd: source?.cwd, timeout: 8000 },
				(error, out) => {
					if (!out) return reject(error ?? new Error("Missing CLI output"));
					ok({ code: error?.code ?? 0, ...JSON.parse(out) });
				},
			);
			pid = child.pid;
			// Rejected arguments can close stdin before the test writes the body.
			child.stdin.on("error", (e) => {
				if (e.code !== "EPIPE") reject(e);
			});
			if (write) write(child.stdin);
			else child.stdin.end(args[0] === "send" ? "hello" : undefined);
		});
	}
	const create = (key = crypto.randomUUID()) =>
		invoke([
			"create",
			"--profile",
			profile,
			"--page",
			"1",
			"--request-id",
			key,
		]);
	function inspect(fn) {
		const db = fixtureDatabase(database);
		try {
			return fn(db);
		} finally {
			db.close();
		}
	}
	return {
		home,
		profile,
		database,
		daemon,
		invoke,
		get pid() {
			return pid;
		},
		create,
		inspect,
	};
}

async function activePair(t, { idle = false } = {}) {
	const d = await dispatchFixture(t);
	const first = await d.create();
	const second = await d.create();
	const [actor, worker] = [first, second].map(({ threadId }) => {
		const thread = d.daemon.threads.get(threadId);
		if (idle && threadId === second.threadId) return thread;
		thread.turns = [
			{
				...assignmentTurn(crypto.randomUUID(), "Working"),
				id: "01951395-4217-7000-8000-0123456789ab",
				status: "inProgress",
				completedAt: null,
			},
		];
		thread.status = { type: "active", activeFlags: [] };
		return thread;
	});
	const core = coreFixture(t, d);
	await core.startCore();
	const latest = () =>
		d.inspect(
			(db) =>
				db.prepare("SELECT turn FROM see WHERE rig=?").get(first.id)?.turn,
		);
	await expect.poll(latest).toBe(actor.turns[0].id);
	return { d, actor, worker, latest, core };
}

async function nextTurn(d, actor, latest) {
	// This new turn began after the old caller made its request.
	const time = Date.now().toString(16).padStart(12, "0");
	const id = `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-000000000001`;
	actor.turns = [
		{ ...actor.turns[0], status: "interrupted", completedAt: 16 },
		{ ...actor.turns[0], id },
	];
	d.daemon.changed(actor);
	await expect.poll(latest).toBe(id);
}

function coreFixture(t, d) {
	const db = fixtureDatabase(d.database);
	let service;
	const args = ["--profile", d.profile];
	const env = { HOME: d.home };
	const preload = receiptGate(d.home);
	const gate = preload.CUT_RECEIPT;
	async function startCore() {
		await stopTrial(d.profile);
		service = spawn(resolve("target/debug/rig-core"), ["serve", ...args], {
			env: { ...env, ...preload },
		});
		await expect
			.poll(() => {
				const result = spawnSync(
					"target/debug/rig",
					["core", "status", ...args],
					{ env, encoding: "utf8", timeout: 1000 },
				);
				return result.status === 0 && JSON.parse(result.stdout).pid;
			})
			.toBe(service.pid);
	}
	async function stopCore(signal = "SIGKILL") {
		const exited = once(service, "exit");
		service.kill(signal);
		const status = await exited;
		assert.deepEqual(status, signal === "SIGTERM" ? [0, null] : [null, signal]);
		service = undefined;
	}
	t.after(async () => {
		if (service?.exitCode === null && !service.signalCode) await stopCore();
		if (db.isTransaction) db.exec("ROLLBACK");
		db.close();
	});
	// Hold a reader so the writer can journal the change but cannot commit.
	// Sleeping background threads say nothing about a particular write.
	async function blocked(action) {
		db.exec("BEGIN; SELECT id FROM pages LIMIT 1");
		const journal = `${d.database}-journal`;
		assert.ok(!existsSync(journal));
		await action();
		await expect.poll(() => existsSync(journal)).toBe(true);
	}
	function arm(kind) {
		// Window frames carry a saved or changed receipt. The one-shot
		// conversation protocol uses its operation name.
		const status =
			kind === "save"
				? "saved"
				: ["delete", "restore", "move"].includes(kind)
					? "changed"
					: undefined;
		writeFileSync(gate, status ? `"status":"${status}"` : `"kind":"${kind}"`);
	}
	async function holdReceipt(kind, action) {
		arm(kind);
		await action();
		await stopped(service.pid);

		assert.equal(existsSync(gate), false);
	}

	async function cut(kind, action, committed) {
		await holdReceipt(kind, action);
		// A frozen background writer can still hold the database lock.
		await stopCore();
		assert.equal(committed(), true);
	}
	async function buffered(kind, action, receiver, whileStopped) {
		await holdReceipt(kind, action);
		const pid = receiver();
		process.kill(pid, "SIGSTOP");
		try {
			await stopped(pid);
			service.kill("SIGCONT");
			await stopCore("SIGTERM");
			await startCore();
			whileStopped?.();
			arm(kind);
		} finally {
			process.kill(pid, "SIGCONT");
		}
	}
	function noReplay() {
		assert.equal(existsSync(gate), true, "replacement received another write");
		rmSync(gate);
	}
	return {
		db,
		startCore,
		stopCore,
		blocked,
		cut,
		holdReceipt,
		buffered,
		noReplay,
		signal: (signal) => service.kill(signal),
	};
}

// Hold a real renderer call at the last step before main can acknowledge it.
function delayedInvocation(t, call, channel = "release-held", kind) {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const preload = join(checkout, "desktop/preload.cjs");
	const original = readFileSync(preload, "utf8");
	assert.ok(original.includes(call));
	writeFileSync(
		preload,
		original.replace(
			call,
			`${kind ? `document.body.dataset.held || request.kind !== ${JSON.stringify(kind)} ? ${call} : ` : ""}new Promise(done => { document.body.dataset.held = "yes"; ipcRenderer.once("${channel}", () => done(${call})); })`,
		),
	);
	return desktop(t, join(checkout, "desktop/main.cjs"));
}

function externalChange(d, kind) {
	const { tree } = fixtureRequest(d.home, d.database, { op: "list" });
	const result = fixtureRequest(d.home, d.database, {
		op: "change",
		treeVersion: tree.treeVersion,
		change:
			kind === "delete"
				? { kind, roots: [1], expected: [1] }
				: { kind, id: tree.undo },
	});
	assert.equal(result.status, "changed");
}

// Installed only in the disposable checkout's preload.
function inventedSee(context, initial) {
	const listeners = new Set();
	let release;
	const clicks = [],
		histories = [],
		reads = [];
	let state = initial,
		reply;
	const publish = (next) => {
		state = next;
		for (const dirty of listeners) dirty();
	};
	context.exposeInMainWorld("fixture", {
		publish,
		release: () => release(),
		answer: (result, next, hold) => {
			reply = {
				result,
				next,
				gate: hold
					? new Promise((resolve) => {
							release = resolve;
						})
					: undefined,
			};
		},
		log: () => ({ clicks, histories, reads }),
	});
	return {
		onDashboard: (callback) => {
			listeners.add(callback);
			return () => listeners.delete(callback);
		},
		dashboard: async () => {
			reads.push(listeners.size);
			return state;
		},
		pilotChange: async (request, accept) => {
			clicks.push({ request, accept });
			state = reply.next;
			return reply.result;
		},
		dashboardAction: async (click) => {
			clicks.push(click);
			await reply.gate;
			state = reply.next;
			return reply.result;
		},
		seeHistory: async (id) => {
			histories.push(id);
			return state.events;
		},
	};
}

async function seeDesktop(t, volume) {
	const checkout = desktopCheckout(t);
	symlinkSync(resolve("target"), join(checkout, "target"));
	const d = desktop(t, join(checkout, "desktop/main.cjs"));
	account(d.home);
	writeFileSync(
		join(d.home, ".local/bin/herdr-app"),
		`#!/bin/sh
case "$1 $2" in
"ls ") echo '{"spaces":[]}' ;;
"do space.new") echo "$3" >> "$HOME/creates"; echo '{"terminal":"t1"}' ;;
esac
`,
		{ mode: 0o700 },
	);
	const db = seedTree(t, d.profile, d.database, [
		[1, "a", "Coastal walks", "", null],
		[2, "b", "Archives", "", null, 2, 1],
		[3, "c", "Distances", "", 1],
	]);
	const add = db.prepare(
		"INSERT INTO conversations(rig,cwd,provider,root,session,account) VALUES(?,'nodes/1','codex','fixture',?,'Local')",
	);
	const link = db.prepare("INSERT INTO links(rig,node) VALUES(?,?)");
	const rows = [
		"Map the cliffs",
		"Find a walking route",
		"Check train times",
		"Verify the elevation",
		"Plan the return",
		"Compare sea views",
		"Check the tides",
		"Review the draft",
		"Trace the old path",
		"Find a picnic spot",
	].map((name, i) => {
		const id = String(i + 1);
		const working = i > 3;
		return {
			id,
			name,
			turn: "a",
			history: "7",
			agent: "codex",
			nodes: [[{ id: "1", name: "Coastal walks" }]],
			section: working ? "Working" : "Your turn",
			activity: working ? "Working" : i === 1 ? "Waiting" : "Finished",
			reason: working ? "Working" : i === 1 ? "Asks permission" : "Finished",
			questions: 0,
			watches: [],
			mail: [],
			since: Math.floor(Date.now() / 1000) - 310,
			watch: "current",
			action: working || i === 1 ? null : "Done",
			line: {
				kind: working ? "task" : "reply",
				text: working
					? "Compare the two paths along the coast."
					: "The route starts by the lighthouse.",
			},
		};
	});
	for (let n = 1; n <= 11; n++) {
		const key = crypto.randomUUID();
		add.run(key, crypto.randomUUID());
		link.run(key, n === 11 ? 2 : 1);
	}
	const away = { id: "11", action: "Undo", turn: "b", history: "8" };
	const initial = {
		rows,
		checked: 11,
		total: 11,
		failed: [],
		terminal: [],
		checkedIds: [...rows.map((r) => r.id), "11"],
		putAwayUndo: [away],
		events: [
			{
				history: "9",
				at: 1798000000,
				actor: "Rig",
				event: "Interrupted",
				turn: "b",
			},
			{
				history: "9",
				at: 1798000000,
				actor: "Rig",
				event: "Resumed",
				turn: "b",
				previous: "a",
			},
			{
				history: "7",
				at: 1797999000,
				actor: "Rig",
				event: "Interrupted",
				turn: "a",
			},
		],
	};
	if (volume) {
		db.prepare("UPDATE pages SET body=? WHERE id=1").run(
			"## Coastal walks\n\nCheck the tide before setting off.\n\n- [ ] Confirm the station entrance\n- [x] Find the lighthouse",
		);
		if (volume === "many") {
			const page = db.prepare(
				"INSERT INTO pages(id,token,title,parent_id,position) VALUES(?,?,?,?,?)",
			);
			for (let i = 4; i < 65; i++)
				page.run(
					i,
					String(i),
					[
						"Harbour",
						"Headland",
						"Footpath",
						"Island",
						"Lighthouse",
						"River mouth",
					][i % 6] +
						" " +
						i,
					i % 4 === 0 ? null : i - 1,
					i,
				);
			for (let i = 12; i <= 77; i++) {
				const key = crypto.randomUUID();
				add.run(key, crypto.randomUUID());
				const node = 4 + ((i - 12) % 60);
				link.run(key, node);
				const id = String(i);
				const path = db
					.prepare("SELECT title FROM pages WHERE id=?")
					.get(node).title;
				rows.push({
					...rows[i % 10],
					id,
					name: `${rows[i % 10].name} · ${path}`,
					nodes: [[{ id: String(node), name: path }]],
					since: rows[0].since - i * 270,
				});
				initial.checkedIds.push(id);
			}
			initial.total = initial.checked = 77;
		} else initial.rows = rows.slice(0, 3);
		for (const row of rows)
			db.prepare(
				"INSERT INTO conversation_names SELECT rig,? FROM conversations WHERE number=?",
			).run(row.name, row.id);
	}
	const preload = join(checkout, "desktop/preload.cjs");
	const marker = "onConnection: (connected) => {";
	writeFileSync(
		preload,
		readFileSync(preload, "utf8").replace(
			marker,
			"\n...(" +
				inventedSee.toString() +
				")(contextBridge," +
				JSON.stringify(initial) +
				")," +
				(volume
					? `talk:async (id,query)=>query.kind!=="page"?true:{running:null,before:null,revision:"1",users:[],turns:Array.from({length:25},(_,i)=>({id:String(i),items:[{id:String(i),atMs:null,kind:"message",from:i%2?"user":"agent",parts:[{kind:"text",text:i%2?"How far is the next crossing?":"The footbridge is "+(i+1)+" miles along the coastal path. Stay on the inland route at high tide."}]}]}))},`
					: "") +
				marker,
		),
	);
	const win = await d.launch(d.profile, undefined, [1440, 850]);
	const button = (name) => win.getByRole("button", { name, exact: true });
	const log = () => win.evaluate(() => window.fixture.log());
	const answer = (result, next) =>
		win.evaluate(([r, s]) => window.fixture.answer(r, s), [result, next]);
	const publish = (s) =>
		win.evaluate((next) => window.fixture.publish(next), s);
	await expect(button("Done Map the cliffs #1")).toBeVisible();
	return { d, win, button, log, answer, publish, initial, rows, away };
}

// The only invented boundary is the Window bridge in this temporary preload.
function inventedAct(context) {
	const dirty = new Set(),
		calls = [];
	let fault,
		replyLost = false,
		release,
		paused;
	const state = {
		change: "0",

		draft: "From Core",
		work: { kind: "running", turn: "t1" },
		current: true,
		requests: [],
		attempts: [],
		warning: null,
	};
	function publish(patch) {
		Object.assign(state, patch);
		state.change = String(Number(state.change) + 1);
		for (const notify of dirty) notify();
	}
	context.exposeInMainWorld("actTrial", {
		news: (current = true) => {
			state.current = current;
			for (const notify of dirty) notify();
		},
		delivered: (attempt) => {
			state.attempts = [{ ...attempt, state: "delivered" }];
			for (const notify of dirty) notify();
		},
		loseEditThenRefuse: () => {
			fault = "edit";
		},
		publish,
		calls: () => calls,
		lose: () => {
			replyLost = true;
		},
		pause: () => {
			paused = new Promise((resolve) => {
				release = resolve;
			});
		},
		release: () => {
			release();
			paused = undefined;
		},
		snapshot: () => state,
	});
	return {
		onDashboard: (fn) => {
			dirty.add(fn);
			return () => dirty.delete(fn);
		},
		dashboard: async () => ({
			checkedIds: ["1"],
			rows: [],
			total: 1,
			checked: 1,
			putAwayUndo: [],
			terminal: [],
			failed: [],
			issues: state.attempts
				.filter((a) => a.state === "unknown")
				.map((a) => ({ id: "1", name: "Codex #1", attempt: a.id })),
		}),
		act: async (id, request) => {
			const r = request;
			calls.push({ id, ...r });
			const reply = (outcome = "applied") => ({
				snapshot: {
					...state,
					permission: state.requests.length > 0,
					requests: r.kind === "inspect" ? state.requests : [],
				},
				outcome,
				message: null,
			});
			if (r.kind === "inspect") return reply();
			if (fault === "read" && r.kind === "read") {
				fault = "send";
				return undefined;
			}
			if (r.kind === "read")
				return reply(
					r.client && !state.attempts.some((a) => a.client === r.client)
						? "missing"
						: "applied",
				);
			if (paused) await paused;
			if (fault === "edit" && r.kind === "edit") {
				state.draft = r.text;
				fault = "read";
				return undefined;
			}
			if (fault === "send" && r.kind === "send") {
				fault = undefined;
				return reply("rejected");
			}
			if (r.change !== undefined && r.change !== state.change)
				return reply("rejected");
			if (r.kind === "send" || r.kind === "edit") {
				state.draft = r.kind === "edit" ? r.text : "";
				if (state.draft === "Keep at close") console.log("Saved at close");
			}
			if (r.kind === "send") {
				const later = r.mode === "Later";
				state.attempts.push({
					id: r.client,
					client: r.client,
					text: r.text,
					mode: r.mode,
					atMs: Date.now(),
					state: later ? "queued" : "unknown",
					queue: later ? "q" : null,
					removing: false,
					retryable: !later,
					warning: null,
				});
				if (!later) state.work = { kind: "running", turn: "t2" };
			}
			if (r.kind === "retry" || r.kind === "remove")
				state.attempts = state.attempts.filter((a) => a.id !== r.attempt);
			if (r.kind === "stop") state.work = { kind: "stopped", turn: r.turn };
			if (r.kind === "resume") state.work = { kind: "running", turn: "t3" };
			if (r.kind === "answer")
				state.requests = state.requests.filter((q) => q.key !== r.key);
			publish({});
			if (replyLost) {
				replyLost = false;
				return undefined;
			}
			return reply();
		},
	};
}

async function secondWindow(d) {
	const w = d.windows()[1] ?? (await d.nextWindow());
	assert.equal(d.windows().length, 2);
	w.setDefaultTimeout(4000);
	w.on("pageerror", console.error);
	await expect(w.locator("[data-pages-loaded=true]")).toBeVisible();
	return w;
}

export {
	account,
	activePair,
	askPerson,
	assignmentTurn,
	busyConversation,
	childOf,
	confirmDelete,
	coreFixture,
	delayedInvocation,
	desktop,
	desktopCheckout,
	dispatchFixture,
	expectUnverifiedAttachment,
	externalChange,
	fixtureDatabase,
	fixtureRequest,
	fixtures,
	inspectPendingLaunch,
	inventedAct,
	nameConversations,
	nextTurn,
	openQuestions,
	plannedFolder,
	question,
	reopenTab,
	rowAction,
	savedTabs,
	secondWindow,
	seeDesktop,
	seedChat,
	seedTree,
	sharedDaemon,
	sharedEditor,
	stopTrial,
	trial,
	waitingForLock,
	writeOnNode,
};
