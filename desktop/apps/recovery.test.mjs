import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { desktop, seedTree } from "../fixture-pages.mjs";
import { appDesktop, guest, otherWindow, selectDocument } from "./fixture.mjs";

async function setup(t, app = "kanban") {
	const source = resolve("examples/apps", app);
	const patch = mkdtempSync("/tmp/rig-update-");
	t.after(() => rmSync(patch, { recursive: true, force: true }));
	cpSync(source, patch, { recursive: true });
	const manifest = join(patch, "rig.json");
	const config = JSON.parse(readFileSync(manifest));
	config.version = "1.1.0";
	writeFileSync(manifest, JSON.stringify(config));
	const d = appDesktop(
		t,
		[
			[1, "a", "Work", "Notes stay", null],
			[2, "b", "Kitchen", "Other note", null],
			[3, "c", "Test task", "", 1],
		],
		[
			{
				node: 1,
				id: "work",
				name: "Board",
				default: "app",
				bundles: [source, patch],
			},
		],
	);
	const a = await d.launch();
	const open = async (w) => {
		await expect.poll(async () => !!(await guest(d, w))).toBe(true);
		const page = await guest(d, w);
		page.setDefaultTimeout(4000);
		return page;
	};
	return { d, a, open };
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const version = (w) => w.getByLabel("App version");

const changes = [
	["1.0.0", "1.1.0"],
	["1.1.0", "1.0.0"],
];
for (const [from, to] of changes)
	test(`switch to ${to} protects open input, delayed saves and failed local writes in another window`, async (t) => {
		const { d, a, open } = await setup(t);
		await a.locator("#page-1").click();
		if (from !== "1.0.0") await version(a).selectOption(from);
		await expect(version(a)).toHaveValue(from);
		await a.keyboard.press("Control+Shift+n");
		const b = await otherWindow(d);
		await b.locator("#page-1").click();
		let board = await open(b);
		await button(board, "Rename Done").click();
		const input = board.getByLabel("Column name");
		await input.fill("Ready for release");
		const veto = async () => {
			if (await a.getByRole("alert").count()) {
				await selectDocument(a, "Note");
				await selectDocument(a, "Board");
				await expect(a.getByRole("alert")).toHaveCount(0);
				await expect(version(a)).toHaveValue(from);
			}
			await version(a).selectOption(to);
			await expect(a.getByRole("alert")).toContainText("Resolve pending");
			await expect(version(a)).toHaveValue(from);
		};
		await veto();
		await expect(input).toHaveValue("Ready for release");
		const gate = Promise.withResolvers();
		const intercepted = Promise.withResolvers();
		await board.route(
			"**/api/command",
			async (route) => {
				intercepted.resolve(route.request());
				await gate.promise;
				await route.abort().catch(() => {});
			},
			{ times: 1 },
		);
		await button(board, "Save").click();
		const original = await intercepted.promise;
		const signature = (r) => [
			r.postData(),
			r.headers()["idempotency-key"],
			r.headers()["if-match"],
		];
		try {
			await veto();
			await expect(board.getByText("Saving…")).toBeVisible();
			if (to === "1.0.0")
				await expect(board.getByRole("alert")).toContainText("Unconfirmed", {
					timeout: 15000,
				});
			await selectDocument(b, "Note");
			await expect.poll(() => board.isClosed()).toBe(true);
			await veto();
			await selectDocument(b, "Board");
			board = await open(b);
			await expect(board.getByRole("alert")).toContainText("Ready for release");
			expect(
				await board.evaluate(
					async () => (await (await fetch("/api/state")).json()).revision,
				),
			).toBe(0);
			const retry = board.waitForRequest("**/api/command");
			await button(board, "Retry").click();
			expect(signature(await retry)).toEqual(signature(original));
		} finally {
			gate.resolve();
		}
		await expect(button(board, "Rename Ready for release")).toBeEnabled();
		await button(board, "Rename Ready for release").click();
		await board.getByLabel("Column name").fill("Ship Friday");
		await failLocalWrite(d, b);
		await button(board, "Save").click();
		await expect(board.getByRole("alert")).toContainText("Ship Friday");
		await expect(board.getByRole("alert")).toContainText(
			"Could not save locally",
		);
		await veto();
		expect(
			await board.evaluate(
				async () => (await (await fetch("/api/state")).json()).revision,
			),
		).toBe(1);
		await selectDocument(b, "Note");
		await selectDocument(b, "Board");
		board = await open(b);
		await expect(board.getByRole("alert")).toContainText("Ship Friday");
		await button(board, "Retry").click();
		await expect(button(board, "Rename Ship Friday")).toBeEnabled();
		await version(a).selectOption(to);
		await expect(version(b)).toHaveValue(to);
		await expect((await open(b)).getByRole("status")).toContainText(
			"Revision 2",
		);
		await d.close();
	});

for (const app of ["counter", "kanban"])
	test(`a lost ${app} module offers a clean retry without losing Notes`, async (t) => {
		const { d, a, open } = await setup(t, app);
		const win = await d.native(a);
		await win.evaluate(() => {
			const prototype = process.getBuiltinModule("node:http").Server.prototype;
			const emit = prototype.emit;
			prototype.emit = function (event, ...args) {
				if (event === "request" && args[0].url === "/client.js") {
					prototype.emit = emit;
					const response = args[1];
					response.writeHead(200, {
						"content-type": "text/javascript",
						"content-length": 4000,
					});
					response.write("// cut", () => response.destroy());
					return true;
				}
				return emit.call(this, event, ...args);
			};
		});
		await a.locator("#page-1").click();
		await button(a, "Retry").click();
		const board = await open(a);
		await expect(
			button(board, app === "kanban" ? "Rename Done" : "Increment"),
		).toBeEnabled();
		await selectDocument(a, "Note");
		await expect(d.body()).toHaveText("Notes stay");
		await d.close();
	});

for (const [from, to] of changes)
	test(`failed pin publication to ${to} before and after rename`, async (t) => {
		const { d, a, open } = await setup(t);
		await a.locator("#page-1").click();
		if (from !== "1.0.0") await version(a).selectOption(from);
		await expect(version(a)).toHaveValue(from);
		const board = await open(a);
		await button(board, "Rename Done").click();
		await board.getByLabel("Column name").fill("Published");
		await button(board, "Save").click();
		await expect(button(board, "Rename Published")).toBeEnabled();
		await a.keyboard.press("Control+Shift+n");
		const b = await otherWindow(d);
		await b.locator("#page-1").click();
		await expect(button(await open(b), "Rename Published")).toBeEnabled();
		const win = await d.native(a);
		await win.evaluate(() => {
			const fs = process.getBuiltinModule("node:fs");
			const rename = fs.renameSync;
			fs.renameSync = (src, dst) => {
				if (String(dst).endsWith("/.active-pin.json")) {
					fs.renameSync = rename;
					throw Error("ENOSPC");
				}
				return rename(src, dst);
			};
		});
		await version(a).selectOption(to);
		await expect(a.getByRole("alert")).toContainText(
			"Could not switch version",
		);
		await expect(version(a)).toHaveValue(from);
		await expect(button(await open(a), "Rename Published")).toBeEnabled();
		await win.evaluate(() => {
			const fs = process.getBuiltinModule("node:fs");
			const sync = fs.fsyncSync;
			fs.fsyncSync = (fd) => {
				if (
					fs
						.readlinkSync(`/proc/self/fd/${fd}`)
						.endsWith("/apps/instances/work")
				) {
					fs.fsyncSync = sync;
					throw Error("EIO");
				}
				return sync(fd);
			};
		});
		await version(a).selectOption(to);
		await expect(b.getByRole("alert")).toContainText("Restart Rig");
		await expect(button(b, "Retry")).toHaveCount(0);
		await expect(a.getByRole("alert")).toContainText("Restart Rig");
		await expect(button(a, "Retry")).toHaveCount(0);
		await selectDocument(a, "Note");
		await expect(d.body()).toHaveText("Notes stay");
		await d.close();
		const w = await d.launch();
		await w.locator("#page-1").click();
		await expect(version(w)).toHaveValue(to);
		await expect(button(await open(w), "Rename Published")).toBeEnabled();
		await d.close();
	});

async function failLocalWrite(d, b) {
	const win = await d.native(b);
	await win.evaluate(() => {
		const fs = process.getBuiltinModule("node:fs");
		const open = fs.openSync;
		fs.openSync = (path, ...args) => {
			if (
				String(path).includes(".command-secondary.json.") &&
				args[0] === "wx"
			) {
				fs.openSync = open;
				throw Error("ENOSPC");
			}
			return open(path, ...args);
		};
	});
}

async function warnings(d, response = 0) {
	const notices = await d.evaluateHandle(({ dialog }) => {
		const calls = [];
		dialog.showMessageBox = async (_win, options) => {
			calls.push(options);
			return { response: calls.response ?? 0 };
		};
		return calls;
	});
	await notices.evaluate((calls, value) => {
		calls.response = value;
	}, response);
	return async (index = 0) => {
		await expect
			.poll(() => notices.evaluate((calls, i) => calls[i]?.detail, index))
			.toContain("node #1");
		return notices.evaluate((calls, i) => calls[i], index);
	};
}
async function revision(board) {
	return board.evaluate(
		async () => (await (await fetch("/api/state")).json()).revision,
	);
}
async function rename(board, title) {
	await button(board, "Rename Done").click();
	await board.getByLabel("Column name").fill(title);
}
async function secondBoard(d, a, open) {
	await a.keyboard.press("Control+Shift+n");
	const b = await otherWindow(d);
	await b.locator("#page-1").click();
	return { b, board: await open(b) };
}
const command = (request) => ({
	body: request.postData(),
	revision: request.headers()["if-match"],
	key: request.headers()["idempotency-key"],
});

test("a disconnected rename survives Notes and navigation at its original revision", async (t) => {
	const { d, a, open } = await setup(t);
	await a.locator("#page-1").click();
	const first = await open(a);
	await rename(first, "Keep my words Ω");
	const warning = await warnings(d);
	// Interrupt only this fixture's connected backend.
	const pid = d.electronPid();
	const children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
		.trim()
		.split(" ");
	const backend = children.find((id) =>
		readFileSync(`/proc/${id}/cmdline`, "utf8")
			.split("\0")
			.includes("backend.py"),
	);
	expect(backend).toBeTruthy();
	process.kill(Number(backend), "SIGKILL");
	const dialog = first.getByRole("dialog");
	await expect(dialog).toContainText("Disconnected");
	await selectDocument(a, "Note");
	await expect(d.body()).toBeFocused();
	await d.body().press("Control+End");
	await a.keyboard.insertText(" here");
	await d.saved();
	await a.locator("#page-2").click();
	await expect(d.body()).toHaveText("Other note");
	expect(
		await first.evaluate(
			async () =>
				(
					await fetch("/rig/open", {
						method: "POST",
						body: JSON.stringify({ id: 3 }),
					})
				).status,
		),
	).toBe(423);
	expect(
		await (await d.native(a)).evaluate((w) => w.contentView.children.length),
	).toBe(0);
	const { b, board } = await secondBoard(d, a, open);
	await rename(board, "From other window");
	await button(board, "Save").click();
	await expect(button(board, "Rename From other window")).toBeEnabled();
	await version(b).selectOption("1.1.0");
	await expect(b.getByRole("alert")).toContainText("Resolve pending");
	expect(d.probe(d.probe().instance).status).toBe("veto");
	expect((await warning()).detail).toContain("main window");
	await a.locator("#page-1").click();
	expect((await open(a)).url()).toBe(first.url());
	await expect(first.getByLabel("Column name")).toHaveValue("Keep my words Ω");
	await button(dialog, "Reconnect").click();
	await expect(button(dialog, "Save")).toBeEnabled();
	expect(await revision(first)).toBe(1);
	const req = first.waitForRequest("**/api/command");
	await button(dialog, "Save").click();
	expect(command(await req).revision).toBe('"0"');
	await expect(first.locator("footer").getByRole("alert")).toContainText(
		"Conflict",
	);
	await button(first, "Discard").click();
	await expect(button(first, "Rename From other window")).toBeEnabled();
	await button(first, "Rename From other window").click();
	await button(first, "Cancel").click();
	await selectDocument(a, "Note");
	await expect.poll(() => first.isClosed()).toBe(true);
	await expect(d.body()).toHaveText("Notes stay here");
	await d.close();
});

test("normal quit and launcher drain protect a failed second-window edit on Notes", async (t) => {
	const { d, a, open } = await setup(t);
	await a.locator("#page-1").click();
	const first = await open(a);
	const { b, board } = await secondBoard(d, a, open);
	const warning = await warnings(d);
	await rename(board, "Send once Ω");
	await failLocalWrite(d, b);
	const req = board.waitForRequest("**/api/command");
	await button(board, "Save").click();
	const original = command(await req);
	await expect(board.getByRole("alert")).toContainText(
		"Could not save locally",
	);
	await selectDocument(b, "Note");
	await expect.poll(() => board.isClosed()).toBe(true);
	await d.requestClose();
	expect((await warning()).detail).toContain("second window");
	expect(d.probe(d.probe().instance).status).toBe("veto");
	expect((await warning(1)).buttons).toContain("Discard edit");
	await button(first, "Rename Done").click();
	await button(first, "Cancel").click();
	await button(b, "Edit here").click();
	await b.getByLabel("Node title").fill("Still editable");
	await d.saved();
	await selectDocument(b, "Board");
	const restored = await open(b);
	await expect(restored.getByRole("alert")).toContainText("Send once Ω");
	expect(await restored.evaluate(() => window.rigPendingCommand)).toEqual(
		original,
	);
	expect(await revision(restored)).toBe(0);
	const retry = restored.waitForRequest("**/api/command");
	await button(restored, "Retry").click();
	expect(command(await retry)).toEqual(original);
	await expect(button(restored, "Rename Send once Ω")).toBeEnabled();
	await d.close();
	const w = await d.launch();
	await w.locator("#page-1").click();
	const reopened = await open(w);
	await expect(button(reopened, "Rename Send once Ω")).toBeEnabled();
	expect(await revision(reopened)).toBe(1);
	await d.close();
});

test("an explicit discard releases a parked editor even while another node is selected", async (t) => {
	const { d, a, open } = await setup(t);
	await a.locator("#page-1").click();
	const board = await open(a);
	await rename(board, "Discard me");
	const warning = await warnings(d, 1);
	await a.locator("#page-2").click();
	await d.requestClose();
	expect((await warning()).buttons[1]).toBe("Discard edit");
	await expect.poll(() => board.isClosed()).toBe(true);
	await d.close();
});

test("an editor save refusal after app preparation restores both app views", async (t) => {
	const { d, a, open } = await setup(t);
	await a.locator("#page-1").click();
	const first = await open(a);
	const { board } = await secondBoard(d, a, open);
	await expect(button(board, "Rename Done")).toBeEnabled();
	d.db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await d.title().fill("Hold this title");
	expect(d.probe(d.probe().instance).status).toBe("veto");
	await expect(d.title()).toHaveValue("Hold this title");
	for (const page of [first, board]) {
		await button(page, "Rename Done").click();
		await button(page, "Cancel").click();
	}
	d.db.exec("DROP TRIGGER reject_save");
	await d.retry();
	await d.saved();
	await d.close();
});

test("quit collects a command held in Chromium and restart does not replay it", async (t) => {
	const { d, a, open } = await setup(t);
	await a.locator("#page-1").click();
	const board = await open(a);
	await rename(board, "Await my decision");
	const held = Promise.withResolvers();
	await board.route("**/api/command", (route) => {
		held.resolve(command(route.request()));
	});
	await button(board, "Save").click();
	const original = await held.promise;
	await d.close();
	const w = await d.launch();
	await w.locator("#page-1").click();
	const reopened = await open(w);
	await expect(reopened.getByRole("alert")).toContainText("Await my decision");
	expect(await reopened.evaluate(() => window.rigPendingCommand)).toEqual(
		original,
	);
	expect(await revision(reopened)).toBe(0);
	await button(reopened, "Discard").click();
	await expect(button(reopened, "Rename Done")).toBeEnabled();
	await d.close();
});

test("a failed handoff keeps the live guest and vetoes closure until inspection recovers", async (t) => {
	const { d, a, open } = await setup(t);
	await a.locator("#page-1").click();
	const board = await open(a);
	await rename(board, "Still in the dialog");
	const warning = await warnings(d);
	const win = await d.native(a);
	await win.evaluate((w) => {
		const wc = w.contentView.children[0].webContents;
		const inspect = wc.executeJavaScript.bind(wc);
		w.inspectCount = 0;
		wc.executeJavaScript = (code, ...args) => {
			if (code.includes("rigPendingCommand")) {
				if (++w.inspectCount === 2) wc.executeJavaScript = inspect;
				return Promise.reject(Error("Inspection interrupted"));
			}
			return inspect(code, ...args);
		};
	});
	await selectDocument(a, "Note");
	await expect.poll(() => win.evaluate((w) => w.inspectCount)).toBe(1);
	expect(d.probe(d.probe().instance).status).toBe("veto");
	expect((await warning()).detail).toContain("Could not check");
	await selectDocument(a, "Board");
	expect((await open(a)).url()).toBe(board.url());
	await expect(board.getByLabel("Column name")).toHaveValue(
		"Still in the dialog",
	);
	await button(board, "Cancel").click();
	await d.close();
});

test("a CLI detach cannot retire a parked production app until the draft is resolved", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [[1, "a", "Work", "Keep this", null]]);
	const release = join(d.home, "form");
	cpSync(resolve("examples/apps/static"), release, { recursive: true });
	writeFileSync(
		join(release, "frontend/index.html"),
		`<input aria-label="Draft" oninput="this.toggleAttribute('data-rig-dirty', !!this.value)">`,
	);
	const a = await d.launch();
	await a.locator("#page-1").click();
	const cli = (...args) =>
		JSON.parse(
			execFileSync(
				"target/debug/rig",
				["app", ...args, "--profile", d.profile],
				{ env: { HOME: d.home } },
			),
		);
	cli("install", release);
	const change = async (kind, expected, ...args) => {
		const id = crypto.randomUUID();
		cli(
			kind,
			"1",
			...args,
			"--request-id",
			id,
			"--revision",
			String(cli("list").revisions[1] ?? 0),
		);
		await expect.poll(() => cli("status", id).status).toBe(expected);
	};
	await expect
		.poll(() => a.evaluate(() => window.localApps.catalog()?.releases.length))
		.toBe(1);
	expect(
		await a.evaluate(() =>
			window.localApps.manage({
				action: "approve",
				app: "checklist",
				version: "1.0.0",
			}),
		),
	).toEqual({});
	await change("attach", "applied", "checklist", "1.0.0");
	const app = a.locator(".application-entry");
	await selectDocument(a, "Release checklist");
	await expect.poll(async () => !!(await guest(d, a))).toBe(true);
	const form = await guest(d, a);
	await form.getByLabel("Draft").fill("Still typing");
	await selectDocument(a, "Note");
	await change("detach", "rejected");
	await expect(d.body()).toHaveText("Keep this");
	await selectDocument(a, "Release checklist");
	await expect(form.getByLabel("Draft")).toHaveValue("Still typing");
	await form.getByLabel("Draft").fill("");
	await change("detach", "applied");
	await expect(app).toHaveCount(0);
	await expect.poll(() => form.isClosed()).toBe(true);
	await d.close();
});
