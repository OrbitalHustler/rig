import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { desktop, seedTree } from "../fixture-pages.mjs";
import { guest, selectDocument } from "./fixture.mjs";

test("an installed release requires approval, retains edits and pins only the chosen node", async (t) => {
	const d = desktop(t);
	seedTree(t, d.profile, d.database, [
		[1, "a", "Work", "Notes stay", null],
		[2, "b", "Kitchen", "Other notes", null],
		[3, "c", "Cut release", "", 1],
		[4, "d", "Order samples", "", 2],
		[5, "e", "Release", "", null],
	]);
	const cli = (...args) =>
		JSON.parse(
			execFileSync(
				"target/debug/rig",
				["app", ...args, "--profile", d.profile],
				{ env: { HOME: d.home }, encoding: "utf8" },
			),
		);
	const install = (source) => cli("install", resolve(source));
	const board = join(d.home, "board");
	const external = process.env.RIG_KANBAN_SOURCE;
	execFileSync(".rig/venv/bin/python", [
		join(external || "examples/apps", "build.py"),
		external || "examples/apps/kanban",
		board,
	]);
	const folder = join(d.profile, "nodes/1");
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "plan.md"), "# Release plan");
	let w = await d.launch(d.profile, undefined, [1600, 900]);
	await w.locator("#page-1").click();
	const catalog = () => w.evaluate(() => window.localApps.catalog());
	const manage = async (operation) => {
		const reply = await w.evaluate(
			(op) => window.localApps.manage(op),
			operation,
		);
		assert.deepEqual(reply, {});
	};
	const approve = (version, app = "kanban") =>
		manage({ action: "approve", app, version });
	async function change(kind, node, version = "1.0.0", app = "kanban") {
		const state = await catalog();
		await manage({
			action: "request",
			kind,
			node,
			app,
			version,
			default: "app",
			revision: state.revisions[node] ?? 0,
		});
	}
	async function open(node, name = "Kanban") {
		await w.locator(`#page-${node}`).click();
		await selectDocument(w, name);
		await expect.poll(async () => !!(await guest(d, w))).toBe(true);
		const page = await guest(d, w);
		page.setDefaultTimeout(5000);
		return page;
	}
	install(board);
	await expect.poll(async () => (await catalog())?.releases.length).toBe(1);
	const id = randomUUID();
	assert.equal(
		cli("attach", "1", "kanban", "1.0.0", "--revision", "0", "--request-id", id)
			.status,
		"pending",
	);
	await expect.poll(async () => (await catalog()).pending.length).toBe(1);
	assert.ok(!(await guest(d, w)));
	await w.getByRole("button", { name: "Apps", exact: true }).click();
	const settings = w.getByRole("dialog", { name: "Node apps" });
	await expect(settings).toContainText("Pending attach");
	await d.shot("app-approval");
	await settings.getByRole("button", { name: "Approve release" }).click();
	await expect.poll(() => cli("status", id).status).toBe("applied");
	await settings.getByRole("button", { name: "Close", exact: true }).click();
	await change("attach", 2);
	install("examples/apps/static");
	await expect.poll(async () => (await catalog()).releases.length).toBe(2);
	await approve("1.0.0", "checklist");
	await change("attach", 5, "1.0.0", "checklist");
	const checklist = await open(5, "Release checklist");
	await expect(
		checklist.getByRole("heading", { name: "Release checklist" }),
	).toBeVisible();
	let work = await open(1);
	// A real file, History and a parked board edit share one document pane.
	const pin = (name) => w.getByRole("button", { name, exact: true });
	await work.getByRole("button", { name: "Rename Done" }).click();
	await work.getByLabel("Column name").fill("Review later");
	await pin("plan.md").click();
	await expect(w.locator(".file-view")).toContainText("Release plan");
	await expect.poll(async () => !!(await guest(d, w))).toBe(false);
	await pin("History").click();
	await expect(pin("History")).toHaveAttribute("aria-current", "true");
	await selectDocument(w, "Kanban");
	await expect.poll(async () => !!(await guest(d, w))).toBe(true);
	work = await guest(d, w);
	await expect(work.getByLabel("Column name")).toHaveValue("Review later");
	await work.getByRole("button", { name: "Cancel" }).click();
	await d.shot("files-with-app");
	await d.windowShot(work, "board-in-files");
	await work.getByLabel("Move #3").selectOption({ label: "Done" });
	const done = (page) =>
		page
			.getByRole("region", { name: "Done" })
			.getByRole("button", { name: "Cut release" });
	await expect(done(work)).toBeVisible();
	const path = join(board, "rig.json");
	const manifest = JSON.parse(readFileSync(path));
	writeFileSync(path, JSON.stringify({ ...manifest, version: "1.1.0" }));
	install(board);
	await expect.poll(async () => (await catalog()).releases.length).toBe(3);
	await approve("1.1.0");
	// Fail after publishing Kitchen's new pin but before confirming its
	// directory entry. Core must keep the decision pending across restart.
	const kitchen = (await catalog()).instances.find((i) => i.node === 2);
	await (await d.native(w)).evaluate((_, id) => {
		const fs = process.getBuiltinModule("node:fs");
		const sync = fs.fsyncSync;
		fs.fsyncSync = (fd) => {
			if (fs.readlinkSync(`/proc/self/fd/${fd}`).endsWith(`/instances/${id}`)) {
				fs.fsyncSync = sync;
				throw Error("failed pin sync");
			}
			sync(fd);
		};
	}, kitchen.id);
	const switchId = randomUUID();
	cli(
		"switch",
		"2",
		"1.1.0",
		"--revision",
		String(kitchen.revision),
		"--request-id",
		switchId,
	);
	await expect.poll(async () => (await catalog()).error).toMatch(/Restart/);
	assert.equal(cli("status", switchId).status, "pending");
	await expect(done(work)).toBeVisible();
	await d.crash();
	w = await d.launch();
	await expect.poll(() => cli("status", switchId).status).toBe("applied");
	await expect
		.poll(
			async () =>
				(await catalog())?.instances.find((i) => i.node === 2)?.version,
		)
		.toBe("1.1.0");
	work = await open(1);
	assert.equal(
		(await catalog()).instances.find((i) => i.node === 1).version,
		"1.0.0",
	);
	await expect(done(work)).toBeVisible();
	await change("switch", 2);
	await change("detach", 1);
	await expect(d.body()).toBeVisible();
	await change("attach", 1);
	await d.close();
	w = await d.launch();
	work = await open(1);
	await expect(done(work)).toBeVisible();
	const counter = join(d.home, "counter");
	execFileSync(".rig/venv/bin/python", [
		"examples/apps/build.py",
		"examples/apps/counter",
		counter,
	]);
	install(counter);
	await expect.poll(async () => (await catalog()).releases.length).toBe(4);
	await approve("1.0.0", "counter");
	await change("detach", 5, "1.0.0", "checklist");
	await change("attach", 5, "1.0.0", "counter");
	const widget = await open(5, "Counter");
	await widget.getByRole("button", { name: "Increment" }).click();
	await expect(widget.getByLabel("Count", { exact: true })).toHaveText("1");
	await d.close();
});
