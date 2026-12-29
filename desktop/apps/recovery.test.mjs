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
import { appDesktop, guest, otherWindow } from "./fixture.mjs";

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
		[[1, "a", "Work", "Notes stay", null]],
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
				await button(a, "Notes").click();
				await button(a, "Board").click();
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
			await button(b, "Notes").click();
			await expect.poll(() => board.isClosed()).toBe(true);
			await veto();
			await button(b, "Board").click();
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
		await button(b, "Notes").click();
		await button(b, "Board").click();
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
		await button(a, "Notes").click();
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
		await button(a, "Notes").click();
		await expect(d.body()).toHaveText("Notes stay");
		await d.close();
		const w = await d.launch();
		await w.locator("#page-1").click();
		await expect(version(w)).toHaveValue(to);
		await expect(button(await open(w), "Rename Published")).toBeEnabled();
		await d.close();
	});
