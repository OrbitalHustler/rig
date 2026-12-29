import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { desktop, seedTree, stopTrial, trial } from "../fixture-pages.mjs";
import { guest } from "./fixture.mjs";

const first = "1.0.0";
const next = "2.0.0";
const appButton = (w) =>
	w.getByRole("button", { name: "Counter", exact: true });
const pin = (w) => w.locator(".app-pin");
const catalog = (w) => w.evaluate(() => window.localApps.catalog());

async function setup(
	t,
	{ nodes = 2, refuse = false, stall = [], batch = false } = {},
) {
	const d = desktop(t);
	const ids = Array.from({ length: nodes }, (_, i) => i + 1);
	const db = seedTree(
		t,
		d.profile,
		d.database,
		ids.map((id) => [id, `node${id}`, `Board ${id}`, `Notes ${id}`, null]),
	);
	if (refuse)
		db.exec(`CREATE TRIGGER refuse_finish BEFORE UPDATE ON app_requests
 WHEN OLD.node=1 AND OLD.kind IN ('switch','detach')
 BEGIN SELECT RAISE(ABORT,'finish failed'); END`);
	const w = await d.launch();
	await w.locator("#page-1").click();
	function cli(...args) {
		return JSON.parse(
			execFileSync(
				"target/debug/rig",
				["app", ...args, "--profile", d.profile],
				{ env: { HOME: d.home } },
			),
		);
	}
	const status = (id) => cli("status", id).status;
	const request = (kind, node, requestId = randomUUID()) => {
		const args =
			kind === "attach" ? ["counter", first] : kind === "switch" ? [next] : [];
		const revision = kind === "attach" ? 0 : 1;
		const receipt = cli(
			kind,
			String(node),
			...args,
			"--revision",
			String(revision),
			"--request-id",
			requestId,
		);
		assert.equal(receipt.requestId, requestId);
		return requestId;
	};
	const approve = (version) =>
		w.evaluate(
			(version) =>
				window.localApps.manage({ action: "approve", app: "counter", version }),
			version,
		);
	const install = async (version, blocked = []) => {
		const source = join(d.home, version);
		execFileSync(".rig/venv/bin/python", [
			"examples/apps/build.py",
			"examples/apps/counter",
			source,
		]);
		const path = join(source, "rig.json");
		const manifest = JSON.parse(readFileSync(path));
		manifest.version = version;
		// Identify the actual executable independently of the trusted catalog.
		const page = join(source, "frontend/index.html");
		writeFileSync(
			page,
			readFileSync(page, "utf8").replace(
				"<title>Counter</title>",
				`<title>Counter ${version}</title>`,
			),
		);
		if (blocked.length) {
			// Only the selected instances stall. EOF from the supervisor releases
			// the worker at the real health deadline, even after a failed assertion.

			writeFileSync(
				join(source, "gate.py"),
				`import os, sys
from pathlib import Path
instance = Path(os.environ["RIG_APP_DATA"]).parent.name
if instance in sys.argv[2:]:
    (Path(sys.argv[1]) / instance).touch()
    sys.stdin.read()
else:
    os.execv(sys.executable, [sys.executable, "-BEs", "backend.py"])
`,
			);
			manifest.command = [
				manifest.command[0],
				"-BEs",
				"gate.py",
				d.home,
				...blocked,
			];
		}
		writeFileSync(path, JSON.stringify(manifest));
		cli("install", source);
		await expect
			.poll(async () =>
				(await catalog(w))?.releases.some((r) => r.version === version),
			)
			.toBe(true);
	};
	await install(first);
	assert.deepEqual(await approve(first), {});
	for (const node of ids) {
		const id = request("attach", node);
		await expect.poll(() => status(id)).toBe("applied");
	}
	const instances = cli("list").instances;
	const started = (node) =>
		existsSync(join(d.home, instances.find((i) => i.node === node).id));
	await install(
		next,
		instances.filter((i) => stall.includes(i.node)).map((i) => i.id),
	);
	if (!batch) assert.deepEqual(await approve(next), {});
	async function open(win, node, version = first) {
		await win.locator(`#page-${node}`).click();
		await expect(pin(win)).toHaveText(`v${version}`);
		await appButton(win).click();
		await expect.poll(async () => !!(await guest(d, win))).toBe(true);
		const page = await guest(d, win);
		await expect(page).toHaveTitle(`Counter ${version}`);
		await expect(page.getByRole("button", { name: "Increment" })).toBeEnabled();
		return page;
	}
	return { d, w, db, ids, cli, status, request, approve, started, open };
}

async function incrementOnce(app) {
	const increment = app.getByRole("button", { name: "Increment" });
	await increment.click();
	await expect(app.getByLabel("Count", { exact: true })).toHaveText("1");
	await expect(increment).toBeEnabled();
}

async function editNotes(d, node) {
	await expect(d.body()).toBeEditable();
	await d.body().press("Control+End");
	await d.body().pressSequentially(" edited");
	await expect(d.body()).toHaveText(`Notes ${node} edited`);
	await d.saved();
}

for (const kind of ["switch", "detach"])
	test(`a refused ${kind} finish withholds the guest and leaves Notes usable until confirmation`, async (t) => {
		const { d, w, db, open, request, status, cli } = await setup(t, {
			refuse: true,
		});
		const old = await open(w, 1);
		const id = request(kind, 1);
		await expect.poll(() => old.isClosed()).toBe(true);
		// Check the shell and executable together, including a fresh visit
		// after using an unaffected node.
		async function suspended() {
			await expect
				.poll(async () => {
					const page = await guest(d, w);
					return {
						guest: page ? await page.title() : null,
						labels: await pin(w).allTextContents(),
						notices: await w.getByRole("alert").allTextContents(),
					};
				})
				.toEqual({
					guest: null,
					labels: [],
					notices: [expect.stringMatching(/confirm|pending|retry/i)],
				});
			await expect(d.body()).toBeEditable();
			assert.equal(status(id), "pending");
			assert.ok(
				(await catalog(w)).pending.some((change) => change.requestId === id),
			);
		}
		await suspended();
		await editNotes(d, 1);
		await open(w, 2);
		await expect(w.getByRole("alert")).toHaveCount(0);
		await w.locator("#page-1").click();
		await suspended();
		if (kind === "switch") await d.crash();
		else await stopTrial(d.profile);
		db.exec("DROP TRIGGER refuse_finish");
		const win = kind === "switch" ? await d.launch() : w;
		if (kind === "detach") trial(d.profile, d.home);
		await expect.poll(() => status(id)).toBe("applied");
		const saved = cli("list").instances.find((i) => i.node === 1);
		assert.equal(saved.attached, kind === "switch");
		assert.equal(saved.revision, 2);
		await win.locator("#page-1").click();
		await expect(win.getByRole("alert")).toHaveCount(0);
		if (kind === "switch") {
			await open(win, 1, next);
			await win.getByRole("button", { name: "Notes", exact: true }).click();
		} else {
			await expect(appButton(win)).toHaveCount(0);
			await expect(pin(win)).toHaveCount(0);
		}
		await expect(d.body()).toHaveText("Notes 1 edited");
		await d.close();
	});

test("one approval publishes each confirmed version while a second switch is still pending", async (t) => {
	const { d, w, open, request, approve, started, status } = await setup(t, {
		batch: true,
		stall: [2],
	});
	const original = await open(w, 1);
	const a = request("switch", 1),
		b = request("switch", 2);
	await expect.poll(async () => (await catalog(w)).pending.length).toBe(2);
	const approval = approve(next);
	try {
		await expect.poll(() => started(2)).toBe(true);
		assert.equal(status(a), "applied");
		await expect
			.poll(
				async () => {
					const page = await guest(d, w);
					return {
						label: await pin(w).textContent({ timeout: 1000 }),
						guest: page ? await page.title() : null,
					};
				},
				{ timeout: 3000 },
			)
			.toEqual({ label: `v${next}`, guest: `Counter ${next}` });
		assert.ok(original.isClosed());
		assert.equal(status(b), "pending");
	} finally {
		await approval;
	}
	await expect.poll(() => status(b), { timeout: 8000 }).toBe("rejected");
	await open(w, 2);
	await d.close();
});

test("pending worker health checks do not delay the startup probe or Notes", async (t) => {
	const { d, w, ids, open, started, request, status, cli } = await setup(t, {
		nodes: 3,
		stall: [1, 2, 3],
	});
	for (const node of ids) await incrementOnce(await open(w, node));
	await d.close();
	const requests = ids.map((node) => request("switch", node));
	const launch = performance.now();
	const win = await d.launch();
	await expect.poll(() => started(1)).toBe(true);
	await expect
		.poll(() => d.probe()?.status, { timeout: 15000 })
		.toBe("healthy");
	t.diagnostic(`Healthy after ${Math.round(performance.now() - launch)} ms`);
	await expect(win.locator("[data-pages-loaded=true]")).toBeVisible();
	assert.ok(
		performance.now() - launch < 15000,
		"desktop exceeded the launcher deadline",
	);
	await win.locator("#page-3").click();
	await win.getByRole("button", { name: "Notes", exact: true }).click();
	await editNotes(d, 3);
	assert.equal(status(requests[2]), "pending");
	await expect
		.poll(() => requests.map(status), { timeout: 22000 })
		.toEqual(["rejected", "rejected", "rejected"]);
	assert.ok(ids.every(started));
	for (const i of cli("list").instances) {
		assert.equal(i.version, first);
		const app = await open(win, i.node);
		await expect(app.getByLabel("Count", { exact: true })).toHaveText("1");
	}
	await d.close();
});

test("a lost switch receipt reconnects to the committed selection without another switch", async (t) => {
	const { d, w, open, request, status, cli } = await setup(t, { nodes: 1 });
	const app = await open(w, 1);
	await incrementOnce(app);
	const id = randomUUID();
	const win = await d.native(w);
	// Drop only the committed finish reply on this desktop's actual Core
	// connection. The next catalog read must observe the decision by ID.
	await win.evaluate((window, id) => {
		const { Socket } = process.getBuiltinModule("node:net");
		const read = Socket.prototype.read;
		Socket.prototype.read = function (size) {
			const bytes = read.call(this, size);
			if (bytes?.includes(id) && bytes.includes('"status":"applied"')) {
				Socket.prototype.read = read;
				window.dropped = true;
				this.destroy();
				return null;
			}
			return bytes;
		};
	}, id);
	request("switch", 1, id);
	await expect.poll(() => win.evaluate((window) => window.dropped)).toBe(true);
	await expect.poll(() => status(id)).toBe("applied");
	await expect.poll(() => d.probe()?.status).toBe("healthy");
	const selected = await open(w, 1, next);
	await expect(selected.getByLabel("Count", { exact: true })).toHaveText("1");
	assert.equal(cli("list").instances[0].revision, 2);
	assert.equal((await catalog(w)).pending.length, 0);
	await d.close();
});
