import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import { fixture } from "./fixture-control.mjs";

test("close registration on an unsupported database never means healthy", async (t) => {
	const { db, launch, profile } = fixture(t);
	db.exec("PRAGMA user_version=77");
	await assert.rejects(
		promisify(execFile)(
			"target/debug/rig-core",
			["serve", "--profile", profile, "--trial"],
			{ env: { HOME: profile }, timeout: 4000 },
		),
	);
	const { win, send, manual } = await launch(false);
	await expect(win.getByRole("alert")).toContainText("Couldn’t open pages");
	const reply = await send();
	assert.equal(reply.status, "unavailable");
	assert.equal(
		(await send({ op: "close", instance: reply.instance })).status,
		"unavailable",
	);
	await manual();
	assert.equal(db.prepare("PRAGMA user_version").get().user_version, 77);
});

test("a permissive control directory cannot prove the editor identity", async (t) => {
	const { profile, launch } = fixture(t);
	const folder = join(profile, ".control");
	mkdirSync(folder);
	chmodSync(folder, 0o755);
	const { win, manual } = await launch();
	await expect(win.getByRole("alert")).toContainText("Couldn’t open pages", {
		timeout: 7000,
	});
	assert.equal(existsSync(join(folder, "desktop.sock")), false);
	await manual();
});
