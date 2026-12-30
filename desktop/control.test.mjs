import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import { fixture } from "./fixture-control.mjs";

test("only a live matching renderer can authorize a drain", async (t) => {
	const { launch, profile, db } = fixture(t);
	const first = await launch();
	await expect(first.win.getByRole("heading")).toHaveText(
		"No conversations yet",
	);
	const old = await first.send();
	assert.equal(old.status, "healthy");
	assert.equal(statSync(join(profile, ".control")).mode & 0o777, 0o700);
	await first.manual();
	assert.equal(existsSync(join(profile, ".control/desktop.sock")), false);
	const { win, send, exit } = await launch();
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	const { instance, status } = await send();
	assert.equal(status, "healthy");
	assert.notEqual(instance, old.instance);
	const close = { op: "close", instance };
	for (const wrong of [{ release: "/wrong" }, { profile: "/wrong" }]) {
		assert.equal(await send(wrong), null);
		assert.equal(await send({ ...close, ...wrong }), null);
	}
	assert.equal(await send({ ...close, instance: old.instance }), null);

	const session = await win.context().newCDPSession(win);
	await session.send("Debugger.enable");
	for (const request of [{}, close]) {
		const paused = once(session, "Debugger.paused", {
			signal: AbortSignal.timeout(5000),
		});
		await session.send("Debugger.pause");
		const resume = win.evaluate(() => document.title).catch(() => {});
		await paused;
		assert.equal(await send(request), null);
		assert.equal((await send()).status, "unavailable");
		await session.send("Debugger.resume");
		await resume;
		await expect.poll(async () => (await send())?.status).toBe("healthy");
	}

	await win.getByRole("button", { name: "New node" }).first().click();
	const title = win.getByRole("textbox", { name: "Node title" });
	await expect(title).toBeEditable();
	db.exec(
		"CREATE TRIGGER reject_save BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	await title.fill("Unsaved");
	assert.equal((await send(close)).status, "veto");
	await expect(win.getByRole("alert")).toContainText("save");
	await expect(title).toHaveValue("Unsaved");
	db.exec("DROP TRIGGER reject_save");
	await title.fill("Recovered");
	await win.getByRole("button", { name: "Retry" }).click();
	await expect(win.getByRole("status")).toHaveText("Saved");

	db.exec("BEGIN IMMEDIATE");
	const note = "Exact **draft** Ω";
	await expect(win.locator(".document-editor")).toBeInViewport();
	await win.locator(".cm-content").click();
	await win.keyboard.insertText(note);
	const exited = exit();
	const draining = send(close);
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	assert.equal((await send(close)).status, "unavailable");
	db.exec("ROLLBACK");
	assert.equal((await draining).status, "drained");
	assert.deepEqual(await exited, [0, null]);
	const page = db.prepare("SELECT * FROM pages").get();
	assert.equal(page.title, "Recovered");
	assert.equal(page.body, note);
	assert.equal(
		JSON.parse(db.prepare("SELECT layout FROM frame").get().layout).selected,
		page.id,
	);
});

test("losing the caller during a blocked drain cannot release the close slot", async (t) => {
	const { profile, db, launch } = fixture(t);
	const { win, send, exit } = await launch();
	await expect(win.getByRole("heading")).toHaveText("No conversations yet");
	const path = join(profile, ".control", "desktop.sock");
	const malformed = createConnection(path);
	malformed.end("{");
	await once(malformed, "close", { signal: AbortSignal.timeout(5000) });
	const { instance } = await send();
	db.exec("BEGIN IMMEDIATE");
	const exited = exit();
	const socket = createConnection(path);
	const close = { op: "close", instance };
	socket.end(
		JSON.stringify({
			...close,
			release: process.cwd(),
			profile,
			nonce: randomBytes(16).toString("hex"),
		}),
	);
	await expect(win.getByRole("navigation")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	socket.destroy();
	assert.equal((await send(close)).status, "unavailable");
	db.exec("ROLLBACK");
	assert.deepEqual(await exited, [0, null]);
	assert.ok(db.prepare("SELECT layout FROM frame").get());
});

test("health follows the editor's storage through suspension, exit and recovery", async (t) => {
	const { profile, db, launch, restart } = fixture(t);
	const owner = await restart();
	const { win, send, exit } = await launch();
	await win.getByRole("button", { name: "New node" }).first().click();
	const title = win.getByRole("textbox", { name: "Node title" });
	await expect(title).toBeEditable();
	const { instance, status } = await send();
	assert.equal(status, "healthy");
	const child = owner.pid;
	assert.ok(child);
	db.exec(
		"CREATE TRIGGER reject_held BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'save failed'); END",
	);
	let closing;
	process.kill(child, "SIGSTOP");
	try {
		await expect
			.poll(() => readFileSync(`/proc/${child}/status`, "utf8"))
			.toContain("T (stopped)");
		const started = performance.now();
		assert.notEqual((await send())?.status, "healthy");
		assert.ok(performance.now() - started < 4000);
		await title.fill("Held draft");
		closing = send({ op: "close", instance });
		await expect(win.getByRole("navigation")).toHaveAttribute(
			"aria-busy",
			"true",
		);
	} finally {
		process.kill(child, "SIGCONT");
	}
	assert.equal((await closing).status, "veto");
	await expect(title).toHaveValue("Held draft");
	await expect(title).toBeEditable();
	db.exec("DROP TRIGGER reject_held");
	await win.getByRole("button", { name: "Retry" }).click();
	await expect(win.getByRole("status")).toHaveText("Saved");
	assert.equal(db.prepare("SELECT title FROM pages").get().title, "Held draft");
	await expect.poll(async () => (await send())?.status).toBe("healthy");
	await owner.stop();
	await expect(win.getByRole("status")).toHaveText("Reconnecting…");
	// Core is restarted by its service. The window reconnects without a probe.
	await restart();
	await expect(win.getByRole("status")).toHaveText("Saved");
	await title.fill("Restarted storage");
	await expect(win.getByRole("status")).toHaveText("Saved");
	await expect.poll(async () => (await send())?.status).toBe("healthy");
	const exited = exit();
	assert.equal((await send({ op: "close", instance })).status, "drained");
	assert.deepEqual(await exited, [0, null]);
	assert.equal(existsSync(join(profile, ".control/desktop.sock")), false);
	assert.equal(
		db.prepare("SELECT title FROM pages").get().title,
		"Restarted storage",
	);
});
