import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import {
	account,
	coreFixture,
	desktop,
	expectUnverifiedAttachment,
	fixtureDatabase,
	fixtureRequest,
	plannedFolder,
	reopenTab,
	rowAction,
	seedChat,
} from "./fixture-pages.mjs";

test("uncertain terminal creation survives a second core without a second space", async (t) => {
	const { home, database, profile, launch, create, close, title } = desktop(t);
	const { inventory } = account(home);
	const appPath = join(home, ".local/bin/herdr-app");
	writeFileSync(
		appPath,
		`#!/bin/sh
case "$1 $2" in
"ls ") echo '{"spaces":[]}' ;;
"do space.new") printf '%s\\n' "$3" >> "$HOME/creates"; exit 1 ;;
esac
`,
		{ mode: 0o700 },
	);
	let win = await launch();
	await create();
	await expect(title()).toBeEditable();
	const core = coreFixture(t, { home, database, profile });
	await core.startCore();
	for (const number of [1, 2]) {
		await seedChat(win, "claude");
		await expect(
			win
				.getByRole("group", { name: `Claude #${number}`, exact: true })
				.locator(".session-open"),
		).toBeVisible();
	}
	const name = String.raw`Renderer "alpha" $x \path`;
	await title().fill(name);
	const open = () =>
		win
			.getByRole("group", { name: "Claude #2", exact: true })
			.locator(".session-open")
			.click();
	await open();
	await expect.poll(() => existsSync(join(home, "creates"))).toBe(true);
	const db = fixtureDatabase(database);
	const pending = () =>
		db
			.prepare("SELECT rig,session,nonce,pin FROM conversations WHERE number=2")
			.get();
	const original = pending();
	assert.ok(original.nonce);
	assert.equal(original.pin, null);
	await expect(title()).toBeEditable();
	await core.stopCore();
	await core.startCore();
	const second = execFileSync(
		resolve("target/debug/rig-core"),
		["bridge", database],
		{
			input: JSON.stringify({
				id: 1,
				op: "conversation",
				page: 1,
				request: { action: "open", key: original.rig },
			}),
			env: { HOME: home },
			timeout: 8000,
		},
	);
	assert.match(JSON.parse(second).value.message, /unverified/);
	await expectUnverifiedAttachment(win);
	await close();
	win = await reopenTab(await launch());
	await expect(title()).toBeEditable();
	await core.stopCore();
	await core.startCore();
	await open();
	await expectUnverifiedAttachment(win);
	assert.deepEqual(pending(), original);
	const creations = readFileSync(join(home, "creates"), "utf8")
		.trim()
		.split("\n");
	assert.equal(creations.length, 1);
	assert.equal(JSON.parse(creations[0]).name, "Rig #2");
	assert.deepEqual(JSON.parse(creations[0]).argv.slice(-2), [
		original.rig,
		original.nonce,
	]);
	assert.equal(inventory().length, 2);
	db.close();
	await close();
});

test("explicit profile refusal leaves no launch and allows a fresh start", async (t) => {
	const { home, launch, create, close, database } = desktop(t);
	const { flag, inventory } = account(home);
	const win = await launch();
	await create();
	flag("refuse");
	assert.match((await seedChat(win, "claude")).message, /Nothing was launched/);
	const db = fixtureDatabase(database);
	assert.equal(
		db.prepare("SELECT count(*) AS n FROM conversations").get().n,
		0,
	);
	assert.ok(!existsSync(join(home, "inventory.json")));
	db.close();
	flag("refuse", false);
	await seedChat(win, "claude");
	await expect(
		win
			.getByRole("group", { name: "Claude #1", exact: true })
			.locator(".session-open"),
	).toBeVisible();
	assert.equal(inventory().length, 1);
	await close();
});

for (const lost of [false, true])
	test(
		lost
			? "Losing the Herdr reservation reply never opens another terminal"
			: "Open retries a proven Herdr spawn refusal only on request",
		async (t) => {
			const d = desktop(t);
			const { home, database, launch, create, close } = d;
			const { inventory } = account(home);
			const app = join(home, ".local/bin/herdr-app");
			const log = join(home, "creates");
			writeFileSync(
				app,
				`#!/bin/sh
case "$1 $2" in
"ls ")
    if [ ! -e "$HOME/restored" ]; then /usr/bin/mv "$0" "$0.hidden" || exit 1; fi
    echo '{"spaces":[]}' ;;
"do space.new") echo "$3" >> "$HOME/creates"; echo '{"terminal":"t1"}' ;;
esac
`,
				{ mode: 0o700 },
			);
			let win = await launch();
			await create();
			await seedChat(win, "claude");
			const open = () =>
				win
					.getByRole("group", { name: "Claude #1", exact: true })
					.locator(".session-open")
					.click();
			await open();
			await expect(win.getByText(/Open again to retry/)).toBeVisible();
			const db = fixtureDatabase(database);
			t.after(() => db.close());
			const link = () =>
				db.prepare("SELECT rig,session,nonce,pin FROM conversations").get();
			const original = link();
			assert.equal(original.nonce, null);
			assert.equal(original.pin, null);
			assert.equal(original.session, inventory()[0].sessionId);
			await close();
			writeFileSync(join(home, "restored"), "");
			renameSync(`${app}.hidden`, app);
			win = await reopenTab(await launch());
			await rowAction(win, 0);
			await expect(win.getByText(/Live session found/)).toBeVisible();
			assert.ok(!existsSync(log));
			if (lost) {
				const core = coreFixture(t, d);
				await core.startCore();
				await d.saved();
				await core.cut("attempt", open, () => !!link().nonce);
				await expect(
					win.getByText(/Could not verify the operation/),
				).toBeVisible();
				const pending = link();
				await core.startCore();
				await d.saved();
				await open();
				await expectUnverifiedAttachment(win);
				assert.equal(existsSync(log), false);
				assert.deepEqual(link(), pending);
				await close();
				return;
			}
			await open();
			// The client started, but this fixture supplies no helper. Keep that attempt.
			await expectUnverifiedAttachment(win);
			const pending = link();
			assert.ok(pending.nonce);
			assert.deepEqual(
				pending,
				Object.assign(original, { nonce: pending.nonce }),
			);
			const requests = readFileSync(log, "utf8").trim().split("\n");
			assert.equal(requests.length, 1);
			assert.equal(JSON.parse(requests[0]).name, "Rig #1");
			assert.deepEqual(JSON.parse(requests[0]).argv.slice(-2), [
				pending.rig,
				pending.nonce,
			]);
			assert.equal(inventory().length, 1);
			await close();
		},
	);

test("managed directories isolate duplicate siblings and profiles and explain Claude trust", async (t) => {
	const { home, profile, launch, create, title, close, shot } = desktop(t);
	const { flag, inventory } = account(home);
	const second = join(home, "profile  $two & notes");
	let win = await launch();
	const click = (name) =>
		win.getByRole("button", { name, exact: true }).click();
	for (const [dir, id] of [
		[profile, "1"],
		[profile, "2"],
		[second, "1"],
	]) {
		if (dir === second) {
			await close();
			win = await launch(dir);
		}
		await create();
		await title().fill("Plan");
		if (id === "2") flag("switch");
		else if (dir === second) flag("switch", false);
		await click("All conversations");
		await click("+ New");
		await click("New Claude");
		let cwd = await plannedFolder(win, dir);
		await expect(win.locator(".trust-path")).toHaveText(
			join(dir, "conversations"),
		);
		await expect(win.locator(".launch")).toContainText("current and future");
		await expect(win.locator(".folder-path")).toHaveCSS(
			"white-space",
			"break-spaces",
		);
		await shot("claude-preview");
		await expect(win.locator(".launch b")).toHaveText(
			id === "2" ? "other" : "personal",
		);
		if (dir === second) {
			flag("untrusted");
			await click("Start in background");
			const message = win.locator(".conversation-notice");
			await expect(message).toContainText("CCAM personal");
			assert.ok(
				(await message.textContent()).includes(join(dir, "conversations")),
			);
			assert.ok(!(await message.textContent()).includes(cwd));
			assert.equal(inventory().length, 2);
			await expect(win.locator(".session")).toHaveCount(0);
			await shot("claude-trust");
			flag("untrusted", false);
			await click("Refresh list");
			await click("+ New");
			await click("New Claude");
			cwd = await plannedFolder(win, dir);
		}
		await click("Start in background");
		await expect(win.getByText(/Conversation added/)).toBeVisible();
		assert.equal(inventory().at(-1).cwd, cwd);
		const file = join(home, id === "2" ? "other" : "personal", ".claude.json");
		const { projects } = JSON.parse(readFileSync(file, "utf8"));
		assert.deepEqual(
			Object.keys(projects).sort(),
			(dir === second
				? [join(profile, "conversations"), join(second, "conversations")]
				: [join(profile, "conversations")]
			).sort(),
		);
		assert.equal(
			projects[join(dir, "conversations")].hasTrustDialogAccepted,
			true,
		);
	}
	assert.equal(inventory().length, 3);
	await close();
});

test("managed paths refuse redirected databases, links and files", (t) => {
	const { home, profile, database } = desktop(t);
	account(home);
	mkdirSync(profile);
	const other = join(home, "another");
	mkdirSync(other);
	const create = { op: "create", token: "page" };
	const target = join(other, "pages.sqlite");
	fixtureRequest(home, target, create);
	const before = readFileSync(target);
	symlinkSync(target, database);
	assert.throws(() => fixtureRequest(home, database, create));
	assert.deepEqual(readFileSync(target), before);
	rmSync(database);
	fixtureRequest(home, database, create);
	const run = (request) =>
		fixtureRequest(home, database, { op: "conversation", page: 1, request });
	const parent = join(profile, "conversations");
	symlinkSync(other, parent);
	assert.match(run({ action: "preview" }).message, /cannot open/i);
	rmSync(parent);
	writeFileSync(parent, "data");
	assert.match(run({ action: "preview" }).message, /cannot open/i);
	assert.ok(!existsSync(join(home, "inventory.json")));
});

test("Claude trust lookalikes, missing inventory and conflicting jobs stay uncertain", (t) => {
	const { home, database, profile } = desktop(t);
	mkdirSync(profile);
	const { flag, inventory } = account(home);
	flag("untrusted");
	for (const [index, reason] of [
		"extra",
		"wrong-status",
		"stdout",
		"no-inventory",
		"conflict",
	].entries()) {
		flag(reason);
		fixtureRequest(home, database, { op: "create", token: reason });
		const run = (request) =>
			fixtureRequest(home, database, {
				op: "conversation",
				page: index + 1,
				request,
			});
		const { preview } = run({ action: "preview" });
		const result = run({ action: "start", preview, confirmed: false });
		assert.match(result.message, /Launch uncertain/);
		assert.equal(result.rows.at(-1).key, preview.key);
		assert.equal(result.rows.at(-1).bound, false);
		flag(reason, false);
	}
	assert.equal(inventory().length, 1);
});

test("Claude grants trust only on admitted Start and preserves account settings", (t) => {
	const { home, profile, database } = desktop(t);
	mkdirSync(profile);
	const { inventory, flag } = account(home);
	const dir = join(home, "personal");
	const file = join(dir, ".claude.json");
	const legacy = join(dir, ".config.json");
	const nodes = join(profile, "conversations");
	const lock = `${file}.lock`;
	fixtureRequest(home, database, { op: "create", token: "page" });
	const run = (request) =>
		fixtureRequest(home, database, { op: "conversation", page: 1, request });
	const preview = () => run({ action: "preview" }).preview;
	const start = (p = preview()) =>
		run({ action: "start", preview: p, confirmed: false });
	const fail = () => {
		const result = start();
		assert.match(result.message, /Nothing was launched/);
		assert.deepEqual(result.rows, []);
		assert.ok(!existsSync(join(home, "dispatched")));
		assert.ok(!existsSync(join(home, "inventory.json")));
	};
	const stale = preview();
	assert.ok(!existsSync(file));
	flag("remap");
	assert.match(start(stale).message, /changed/);
	flag("remap", false);
	assert.ok(!existsSync(file));
	assert.ok(!existsSync(join(home, "other", ".claude.json")));
	mkdirSync(lock);
	fail();
	assert.ok(existsSync(lock));
	rmSync(lock, { recursive: true });
	const target = join(home, "outside");
	writeFileSync(target, "{}");
	symlinkSync(target, file);
	fail();
	assert.equal(readFileSync(target, "utf8"), "{}");
	rmSync(file);
	for (const input of [
		"{",
		"null",
		'{"projects":null}',
		'{"projects":{},"projects":{}}',
		JSON.stringify({
			projects: { [nodes]: { hasTrustDialogAccepted: "false" } },
		}),
	]) {
		writeFileSync(file, input);
		fail();
		assert.equal(readFileSync(file, "utf8"), input);
		assert.ok(!existsSync(lock));
	}
	const initial = JSON.stringify({
		projects: {
			[nodes]: { keep: 23, hasTrustDialogAccepted: false },
			[`${nodes}2`]: { keep: true },
		},
		large: "big",
	}).replace('"big"', "12345678901234567890123456789");
	writeFileSync(file, initial);
	for (const mode of [0o400, 0o464]) {
		chmodSync(file, mode);
		fail();
		assert.equal(readFileSync(file, "utf8"), initial);
		assert.equal(statSync(file).mode & 0o777, mode);
		assert.ok(!existsSync(lock));
	}
	chmodSync(file, 0o600);
	const first = preview();
	const result = start(first);
	assert.ok(result.rows[0].bound);
	const after = readFileSync(file, "utf8");
	assert.ok(after.includes("12345678901234567890123456789"));
	assert.deepEqual(JSON.parse(after).projects, {
		[nodes]: { keep: 23, hasTrustDialogAccepted: true },
		[`${nodes}2`]: { keep: true },
	});
	const unchanged = `  ${after}`;
	writeFileSync(file, unchanged);
	assert.ok(start().rows.at(-1).bound);
	assert.equal(readFileSync(file, "utf8"), unchanged);
	writeFileSync(file, initial);
	start(first);
	for (const action of ["check", "open"]) run({ action, key: first.key });
	assert.equal(readFileSync(file, "utf8"), initial);
	assert.equal(inventory().length, 2);
	assert.ok(start().rows.at(-1).bound);
	assert.equal(inventory().length, 3);
	assert.equal(readFileSync(file, "utf8"), after);
	writeFileSync(legacy, "{}");
	writeFileSync(file, initial);
	assert.ok(start().rows.at(-1).bound);
	assert.equal(inventory().length, 4);
	assert.equal(readFileSync(file, "utf8"), initial);
	assert.deepEqual(JSON.parse(readFileSync(legacy, "utf8")), {
		projects: { [nodes]: { hasTrustDialogAccepted: true } },
	});
});

test("CCAM remap after Claude trust prevents dispatch until explicit retry", (t) => {
	const { home, profile, database } = desktop(t);
	mkdirSync(profile);
	const { flag, inventory } = account(home);
	fixtureRequest(home, database, { op: "create", token: "one" });
	const run = (request) =>
		fixtureRequest(home, database, { op: "conversation", page: 1, request });
	const start = () =>
		run({
			action: "start",
			preview: run({ action: "preview" }).preview,
			confirmed: false,
		});
	const log = join(home, "dispatched");
	flag("remap-after-grant");
	const result = start();
	assert.match(result.message, /recheck the CCAM account/);
	assert.deepEqual(result.rows, []);
	assert.ok(!existsSync(log));
	assert.ok(existsSync(join(home, "personal", ".claude.json")));
	assert.ok(!existsSync(join(home, "other", ".claude.json")));
	flag("remap-after-grant", false);
	assert.ok(start().rows[0].bound);
	assert.equal(readFileSync(log, "utf8"), "bg\n");
	assert.equal(inventory().length, 1);
});
