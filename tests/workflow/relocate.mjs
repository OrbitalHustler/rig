// Only inside run.py's private home, network and PID namespaces.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	renameSync,
	rmdirSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect } from "@playwright/test";
import { connect, intercept } from "./link.mjs";

export async function relocation({
	app,
	win,
	button,
	rig,
	root,
	profile,
	lead,
	daemon,
	cli,
	execute,
	answer,
	setModel,
}) {
	const target = "/fixture/moved";
	const old = `${profile}/nodes/1`;
	const cwd = `${target}/nodes/1`;
	const socket = `${root}/app-server-control/app-server-control.sock`;
	function restart() {
		assert.equal(daemon("stop").status, "stopped");
		daemon("start");
	}
	function send(folder) {
		return JSON.parse(
			execFileSync(
				rig,
				[
					"conversation",
					"send",
					lead.id,
					"--profile",
					folder,
					"--client-id",
					crypto.randomUUID(),
				],
				{ input: "hello", timeout: 10000 },
			),
		);
	}
	setModel(() => answer("PRE_MOVE"));
	const { threadId } = send(profile);
	await expect
		.poll(async () => (await cli("read", lead.id)).turns[0]?.answered)
		.toBe(true);
	const original = await cli("read", lead.id);
	assert.match(JSON.stringify(original), /PRE_MOVE/);
	const native = await connect(socket);
	const external = `${profile}-external`;
	mkdirSync(external);
	const { thread } = await native.call("thread/start", { cwd: external });
	await native.call("thread/name/set", {
		threadId: thread.id,
		name: "Outside",
	});
	await native.call("turn/start", {
		threadId: thread.id,
		input: [{ type: "text", text: "external" }],
	});
	await expect
		.poll(
			async () =>
				(
					await native.call("thread/read", {
						threadId: thread.id,
						includeTurns: true,
					})
				).thread.turns[0]?.status,
		)
		.toBe("completed");
	native.client.close();
	await button("Link existing Codex").click();
	const search = win.getByRole("textbox", { name: /Search name/ });
	await search.fill(thread.id);
	await expect(win.locator(".matches button")).toHaveCount(1);
	await search.press("Enter");
	await expect(win.getByText(/Conversation linked/)).toBeVisible();
	await app.close();
	const workerId = crypto.randomUUID();
	const create = (dir) =>
		JSON.parse(
			execFileSync(
				rig,
				[
					"conversation",
					"create",
					"--profile",
					dir,
					"--page",
					"1",
					"--request-id",
					workerId,
				],
				{ timeout: 10000, cwd: "/fixture" },
			),
		);
	const moved = process.argv[2] === "--moved";
	const worker = moved ? create(profile) : null;
	renameSync(profile, target);

	const db = new DatabaseSync(`${target}/pages.sqlite`);
	const rows = () =>
		db.prepare("SELECT * FROM conversations ORDER BY number").all();
	const before = rows();
	assert.equal(before.length, worker ? 3 : 2);
	assert.equal(before[0].cwd, old);
	assert.equal(before[1].cwd, external);
	assert.equal(before[0].root, root);
	assert.equal(before[0].session, threadId);
	const run = (...args) =>
		execute(rig, ["conversation", ...args, "--profile", target], {
			timeout: 15000,
		}).then(({ stdout }) => JSON.parse(stdout));
	if (moved) {
		symlinkSync(target, profile);
		await assert.rejects(run("status", lead.id));
		writeFileSync(
			`${target}/.rig-profile.json`,
			JSON.stringify({
				version: 1,
				id: crypto.randomUUID(),
				inode: String(statSync(target, { bigint: true }).ino),
				aliases: [profile],
			}),
			{ mode: 0o600 },
		);
		assert.equal((await cli("status", lead.id)).threadId, threadId);
		assert.deepEqual(
			await cli("read", worker.id),
			await run("read", worker.id),
		);
		assert.deepEqual(create(profile), worker);
		assert.deepEqual(create(target), worker);
		for (const dir of ["profile", "profile/", "profile/.", "moved", "moved/"]) {
			assert.deepEqual(create(dir), worker);
			const result = await execute(
				rig,
				["conversation", "list", "--profile", dir],
				{ cwd: "/fixture" },
			);
			assert.deepEqual(JSON.parse(result.stdout), await cli("list"));
		}
		cpSync(target, "/fixture/copy", { recursive: true });
		const imported = (dir) =>
			execute(
				rig,
				["conversation", "status", before[1].rig, "--profile", dir],
				{ cwd: "/fixture" },
			);
		await assert.rejects(imported("copy"));
		symlinkSync(target, "/fixture/other");
		await assert.rejects(imported("other"));
		unlinkSync(profile);
		await assert.rejects(imported(target));
		symlinkSync(target, profile);
		assert.equal(
			JSON.parse((await imported("profile")).stdout).threadId,
			thread.id,
		);
		assert.deepEqual(rows(), before);
		db.close();
		restart();
	} else {
		await relocateSingleThread();
	}
	assert.deepEqual(await run("read", lead.id), original);
	assert.equal((await run("status", before[1].rig)).threadId, thread.id);
	const resumed = await connect(socket);
	const result = await resumed.call("thread/resume", { threadId });
	assert.equal(result.thread.cwd, moved ? old : cwd);
	assert.equal(result.thread.id, threadId);
	let call;
	let verified = false;
	setModel((input, id) => {
		assert.equal(id, threadId);
		if (!call) {
			call = crypto.randomUUID();
			return {
				type: "function_call",
				name: "exec_command",
				id: `fc_${call}`,
				call_id: call,
				arguments: JSON.stringify({
					cmd: `pwd && "${rig}" whoami`,
					yield_time_ms: 10000,
				}),
			};
		}
		const output = input.findLast(
			(m) => m.call_id === call && m.type === "function_call_output",
		).output;
		assert.match(output, /Process exited with code 0/);
		const [actual, identity] = output.split("Output:\n")[1].trim().split("\n");
		assert.equal(actual, cwd);
		assert.deepEqual(JSON.parse(identity), {
			id: lead.id,
			page: 1,
			profile: target,
			executable: rig,
		});
		verified = true;
		return answer("POST_MOVE");
	});
	assert.equal(send(target).threadId, threadId);
	await expect
		.poll(async () => (await run("read", lead.id)).turns[1]?.answered, {
			timeout: 15000,
		})
		.toBe(true);
	assert.ok(verified);
	resumed.client.close();
	restart();
	const final = await run("read", lead.id);
	assert.equal(final.threadId, threadId);
	if (worker) {
		assert.equal((await cli("status", worker.id)).threadId, worker.threadId);
		assert.equal((await cli("list")).conversations.length, 3);
		assert.equal((await cli("status", before[1].rig)).threadId, thread.id);
	}
	assert.deepEqual(final.turns[0], original.turns[0]);
	assert.match(JSON.stringify(final.turns[1]), /POST_MOVE/);
	console.log("PASS relocation", { threadId, root, cwd, whoami: lead.id });
	async function relocateSingleThread() {
		const move = (from = profile) => run("relocate", lead.id, "--from", from);
		const refused = (from) =>
			assert.rejects(
				move(from),
				(e) => e.code === 1 && !!JSON.parse(e.stdout).error,
			);

		await assert.rejects(run("status", lead.id));
		await refused();
		restart();
		mkdirSync(profile);
		await refused();
		rmdirSync(profile);
		symlinkSync(target, "/fixture/alias");
		await refused("/fixture/alias/../profile");
		for (const path of [
			`${target}/.git`,
			`${cwd}/.git`,
			`${target}/SingletonLock`,
		]) {
			writeFileSync(path, "gitdir: /missing/worktrees/sample");
			await refused();
			unlinkSync(path);
		}
		for (const [number, column, value] of [
			[1, "root", "/wrong"],
			[1, "session", null],
			[1, "nonce", "busy"],
			[1, "provider", "claude"],
			[2, "cwd", cwd],
			[2, "session", threadId.toUpperCase()],
		]) {
			const change = db.prepare(
				`UPDATE conversations SET ${column}=? WHERE number=?`,
			);
			change.run(value, number);
			await refused();
			change.run(before[number - 1][column], number);
		}
		db.exec("UPDATE pages SET deleted=1 WHERE id=1");
		await refused();
		db.exec("UPDATE pages SET deleted=NULL WHERE id=1");
		db.exec(
			"UPDATE conversations SET nonce='busy',pin='pinned' WHERE number=1",
		);
		await refused();
		db.exec("UPDATE conversations SET nonce=NULL,pin=NULL WHERE number=1");
		assert.deepEqual(rows(), before);
		assert.equal(
			db
				.prepare("SELECT name FROM sqlite_master WHERE name='codex_relocation'")
				.get(),
			undefined,
		);
		// Drop dispatch after intent is durable, while Codex still has the old path.
		const proxy = await intercept(socket);
		proxy.log.fault = "queued";
		await refused();
		assert.equal(proxy.log.calls.at(-1).method, "thread/queue/list");
		assert.equal(
			db
				.prepare("SELECT name FROM sqlite_master WHERE name='codex_relocation'")
				.get(),
			undefined,
		);
		proxy.log.fault = "beforeResume";
		await refused();
		assert.equal(proxy.log.calls.at(-1).method, "thread/resume");
		const intent = () =>
			db.prepare("SELECT attempt FROM codex_relocation").get();
		const interrupted = intent();
		assert.ok(interrupted);
		await refused();
		assert.deepEqual(intent(), interrupted);
		assert.equal(
			proxy.log.calls.filter((c) => c.method === "thread/resume").length,
			1,
		);
		proxy.close();
		assert.deepEqual(rows(), before);

		restart();
		await assert.rejects(
			move(),
			(e) => e.code === 2 && JSON.parse(e.stdout).relocation === "pending",
		);
		assert.deepEqual(rows(), before);
		await refused();
		restart();
		const saved = db
			.prepare("SELECT attempt FROM codex_relocation")
			.get().attempt;
		const replace = db.prepare("UPDATE codex_relocation SET attempt=?");
		db.exec("DELETE FROM codex_relocation");
		await refused();
		db.prepare("INSERT INTO codex_relocation VALUES(1,?)").run(saved);
		const changed = JSON.parse(saved);
		changed.evidence.digest[0] ^= 1;
		replace.run(JSON.stringify(changed));
		await refused();
		assert.deepEqual(rows(), before);
		replace.run(saved);
		assert.deepEqual(await move(), {
			id: lead.id,
			threadId,
			cwd,
			relocation: "committed",
		});
		await refused();
		assert.equal(intent(), undefined);
		before[0].cwd = cwd;
		assert.deepEqual(rows(), before);
		db.close();
	}
}
