import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const rig = resolve("target/debug/rig");
const core = resolve("target/debug/rig-core");

function fixture(t) {
	const profile = mkdtempSync(join(tmpdir(), "rig-pages-"));
	const flags = ["--profile", profile];
	const options = {
		env: { HOME: profile },
		cwd: profile,
		encoding: "utf8",
		timeout: 8000,
	};
	let owner;
	let exited;
	t.after(async () => {
		if (owner?.kill("SIGKILL")) await exited;
		rmSync(profile, { recursive: true, force: true });
	});
	async function start(extra = {}) {
		owner = spawn(core, ["serve", ...flags, "--trial"], {
			cwd: profile,
			env: { ...options.env, ...extra },
			stdio: ["ignore", "ignore", "inherit"],
		});
		exited = once(owner, "exit");
		await t.waitFor(() => {
			const result = spawnSync(rig, ["core", "status", ...flags], options);
			assert.equal(result.status, 0);
			assert.equal(JSON.parse(result.stdout).pid, owner.pid);
		});
		return owner;
	}

	function invoke(args, input = "", status = 0, explicit = true) {
		const result = spawnSync(
			rig,
			["page", ...args.map(String), ...(explicit ? flags : [])],
			{ ...options, input },
		);
		assert.ifError(result.error);
		assert.equal(result.status, status, result.stderr || result.stdout);
		assert.equal(result.stderr, "");
		const value = JSON.parse(result.stdout);
		if (status) assert.ok(value.error);
		return value;
	}
	function create(parent) {
		const location = parent === undefined ? [] : ["--parent", parent];
		return invoke(["create", ...location]).id;
	}
	return { profile, options, flags, start, invoke, create };
}

const ids = (tree) => tree.pages.map((page) => page.id);
const version = (tree) => ["--tree-version", tree.treeVersion];

test("a literal --help title is data", async (t) => {
	const { invoke, start } = fixture(t);
	await start();
	const page = invoke(["create", "--title", "--help"], "one\ntwo");
	assert.equal(page.title, "--help");
	assert.equal(invoke(["read", page.id]).body, "one\ntwo");
});

test("page validates arguments and UTF-8 before dispatch", async (t) => {
	const { invoke, flags, start } = fixture(t);
	await start();
	const initial = invoke(["tree"]);
	for (const args of [
		[],
		["list"],
		["read"],
		["read", 0],
		["read", -1],
		["read", "1.5"],
		["tree", 1],
		["tree", ...flags],
		["tree", "--root", 0],
		["tree", "--root", 1, "--root", 2],
		["tree", "--depth", 1],
		["tree", "--root", 1, "--depth", -1],
		["tree", "--root", 1, "--depth", "1.5"],
		["tree", "--root", 1, "--depth", 0, "--depth", 1],
		["read", 1, "--root", 1],
		["create", "--parent", 0],
		["create", "--title", "a", "--title", "b"],
		["append", 1, "--title", "a"],
		["write", 1],
		["write", 1, "--revision", 0],
		["write", 1, "--revision", "9007199254740992"],
		["move", 1],
		["delete", 1],
		["restore", 1],
		["restore", 1, "--tree-version", -1],
		["move", 1, "--tree-version", 0, "--before", "bad"],
	])
		assert.equal(invoke(args, "", 1).outcome, "notDispatched", args.join(" "));
	for (const args of [
		["tree"],
		["tree", "--profile", ""],
		["create", ...flags, "--title"],
	])
		assert.equal(invoke(args, "", 1, false).outcome, "notDispatched");
	assert.equal(
		invoke(["create"], Buffer.from([0xff]), 1).outcome,
		"notDispatched",
	);
	assert.deepEqual(invoke(["tree"]), initial);
});

test(`tree keeps each branch together`, async (t) => {
	const { invoke, start, create } = fixture(t);
	await start();
	const a = create();
	const b = create();
	const a1 = create(a);
	const b1 = create(b);
	const a2 = create(a);
	const leaf = create(a1);
	const tree = invoke(["tree"]);
	assert.deepEqual(ids(tree), [a, a1, leaf, a2, b, b1]);

	const moved = invoke([
		"move",
		a2,
		"--parent",
		a,
		"--before",
		a1,
		...version(tree),
	]);
	assert.deepEqual(ids(moved), [a, a2, a1, leaf, b, b1]);
	assert.deepEqual(invoke(["tree"]), moved);
});

test(`scoped trees keep global versions`, async (t) => {
	const { invoke, start, create } = fixture(t);
	await start();
	const parent = create();
	const root = create(parent);
	const outside = create(parent);
	const a = create(root);
	const b = create(root);
	const leaf = create(a);
	const branch = (...flags) => invoke(["tree", "--root", root, ...flags]);
	const full = invoke(["tree"]);
	const scoped = branch();
	assert.deepEqual(ids(scoped), [root, a, leaf, b]);
	assert.equal(scoped.pages[0].parent, parent);
	assert.equal(scoped.treeVersion, full.treeVersion);
	assert.deepEqual(ids(branch("--depth", 0)), [root]);
	assert.deepEqual(ids(branch("--depth", 1)), [root, a, b]);
	assert.deepEqual(invoke(["tree", "--depth", 2, "--root", root]), scoped);

	const moved = invoke([
		"move",
		b,
		"--parent",
		root,
		"--before",
		a,
		...version(scoped),
	]);
	assert.deepEqual(ids(moved), [parent, root, b, a, leaf, outside]);
	const shallow = branch("--depth", 1);
	assert.deepEqual(ids(shallow), [root, b, a]);
	const remove = (snapshot) => ["delete", a, ...version(snapshot)];
	create(outside);
	assert.equal(invoke(remove(shallow), "", 1).outcome, "rejected");
	const deleted = invoke(remove(branch("--depth", 1)));
	assert.deepEqual(branch(), {
		...deleted,
		pages: deleted.pages.filter((page) => page.id === root || page.id === b),
	});
	for (const id of [a, leaf, 99999]) {
		const error = invoke(["tree", "--root", id], "", 1);
		assert.equal(error.outcome, "rejected");
		assert.match(error.error, new RegExp(`root page ${id} .*not found`, "i"));
	}
	assert.deepEqual(invoke(["tree"]), deleted);
});

test(`page lifecycle`, async (t) => {
	const { invoke, start } = fixture(t);
	await start();
	const tree = () => invoke(["tree"]);
	const read = (id) => invoke(["read", id]);
	const reject = (args, input) =>
		assert.equal(invoke(args, input, 1).outcome, "rejected");
	const initial = tree();
	assert.deepEqual(initial, { pages: [], undo: null, treeVersion: 0 });
	const title = "Résumé 🌱";
	const body = "  \t東京\r\n\n";
	const root = invoke(["create", "--title", title], body);
	assert.ok(Number.isSafeInteger(root.id) && root.id > 0);
	assert.deepEqual(root, {
		id: root.id,
		parent: null,
		title,
		body,
		revision: 1,
	});
	assert.deepEqual(read(root.id), root);
	const first = tree();
	assert.ok(first.treeVersion > initial.treeVersion);
	assert.deepEqual(first.pages, [{ id: root.id, title, parent: null }]);
	const suffix = "🦀\n\t ".repeat(16 * 1024);
	const appended = invoke(["append", root.id], suffix);
	assert.equal(appended.body, body + suffix);
	assert.ok(appended.revision > root.revision);
	assert.deepEqual(tree(), first);
	assert.deepEqual(read(appended.id), appended);
	const write = (page) => ["write", page.id, "--revision", page.revision];
	reject(write(root), appended.body);
	reject(write(root), "obsolete");
	assert.deepEqual(read(root.id), appended);
	const empty = invoke(write(appended), "");
	assert.equal(empty.title, title);
	assert.equal(empty.body, "");
	assert.ok(empty.revision > appended.revision);
	const renamed = invoke([...write(empty), "--title", "Next"], body);
	assert.equal(renamed.title, "Next");
	assert.equal(renamed.body, body);
	assert.ok(renamed.revision > empty.revision);
	assert.equal(tree().treeVersion, first.treeVersion);

	const child = invoke(["create", "--parent", root.id]);
	assert.equal(child.parent, root.id);
	assert.equal(child.body, "");
	const other = invoke(["create"]);
	const current = tree();
	const move = ["move", other.id, "--parent", root.id, "--before", child.id];
	reject([...move, ...version(first)]);
	reject(["delete", root.id, ...version(first)]);
	reject(["move", root.id, "--parent", child.id, ...version(current)]);
	reject(["move", other.id, "--before", child.id, ...version(current)]);
	assert.deepEqual(tree(), current);
	const moved = invoke([...move, ...version(current)]);
	assert.ok(moved.treeVersion > current.treeVersion);
	assert.deepEqual(
		moved.pages.filter((p) => p.parent === root.id),
		[
			{ id: other.id, title: other.title, parent: root.id },
			{ id: child.id, title: child.title, parent: root.id },
		],
	);
	assert.deepEqual(tree(), moved);
	const remove = (snapshot) =>
		invoke(["delete", root.id, ...version(snapshot)]);
	const deleted = remove(moved);
	assert.deepEqual(deleted.pages, []);
	assert.equal(deleted.undo, root.id);
	reject(["read", child.id]);
	reject(["restore", child.id, ...version(deleted)]);
	const restore = (snapshot) => [
		"restore",
		snapshot.undo,
		...version(snapshot),
	];
	const restored = invoke(restore(deleted));
	assert.deepEqual(restored.pages, moved.pages);
	assert.equal(restored.undo, null);
	const extra = invoke(["create", "--parent", root.id], "keep");
	const again = remove(tree());
	reject(restore(deleted));
	assert.deepEqual(tree(), again);
	invoke(restore(again));
	assert.deepEqual(read(extra.id), extra);
	assert.deepEqual(read(root.id), renamed);
});

test("a stopped Core rejects page commands and the agent bridge cannot impersonate the editor", async (t) => {
	const { profile, options, start, invoke } = fixture(t);
	const owner = await start();
	const page = invoke(["create"], "unchanged");
	for (const op of [
		{ op: "list" },
		{ op: "snapshot" },
		{ op: "save", page },
		{ op: "create", token: "outside", treeVersion: 1 },
	]) {
		const reply = JSON.parse(
			execFileSync(core, ["bridge", join(profile, "pages.sqlite")], {
				...options,
				input: JSON.stringify({ id: 1, ...op }),
			}),
		);
		assert.equal(reply.outcome, "notDispatched");
	}
	const exit = once(owner, "exit");
	owner.kill();
	await exit;
	for (const args of [["tree"], ["append", page.id]]) {
		assert.deepEqual(invoke(args, "", 1), {
			error: "Rig Core is unavailable, so open Rig and try again.",
			outcome: "notDispatched",
		});
	}
	await start();
	assert.deepEqual(invoke(["read", page.id]), page);
});

test("page append reports a lost receipt without replay", async (t) => {
	const { invoke, start, profile, options, flags } = fixture(t);
	const gate = join(profile, "cut");
	const library = join(profile, "cut.so");
	execFileSync("cc", [
		"-shared",
		"-fPIC",
		"desktop/cut-receipt.c",
		"-o",
		library,
	]);
	const owner = await start({ LD_PRELOAD: library, CUT_RECEIPT: gate });
	const page = invoke(["create"]);
	const marker = "append-once";
	writeFileSync(gate, marker);
	const writer = spawn(
		rig,
		["page", "append", String(page.id), ...flags],
		options,
	);
	const closed = once(writer, "close");
	let output = "";
	writer.stdout.setEncoding("utf8").on("data", (chunk) => {
		output += chunk;
	});
	writer.stdin.end(marker);
	try {
		await t.waitFor(() =>
			assert.match(
				readFileSync(`/proc/${owner.pid}/status`, "utf8"),
				/State:\s+T/,
			),
		);
		const exited = once(owner, "exit");
		owner.kill("SIGKILL");
		await exited;
		assert.deepEqual(await closed, [2, null]);
		assert.equal(JSON.parse(output).outcome, "unknown");
		await start();
		assert.equal(invoke(["read", page.id]).body, marker);
	} finally {
		writer.kill("SIGKILL");
		await closed;
	}
});

test("History keeps publications apart, pages by revision and restores once", async (t) => {
	const { invoke, start, create } = fixture(t);
	await start();
	const id = create();
	for (let i = 0; i < 52; i++)
		invoke(["append", id, "--reason", "Add a stop"], "π\n");
	const first = invoke(["history", id]);
	assert.equal(first.entries.length, 50);
	assert.ok(first.more);
	assert.equal(first.entries[0].author, "Terminal");
	assert.equal(first.entries[0].reason, "Add a stop");
	invoke(["append", id], "new");
	const rest = invoke([
		"history",
		id,
		"--before",
		first.entries.at(-1).revision,
	]);
	assert.deepEqual(
		rest.entries.map((e) => e.revision),
		[3, 2, 1],
	);
	assert.equal(rest.more, false);
	assert.equal(rest.entries.at(-1).reason, "create");
	const bring = ["revert", id, "--to", 2, "--revision"];
	invoke([...bring, 53], "", 1);
	invoke([...bring, 54, "--reason", "   "], "", 1);
	invoke([...bring, 54, "--reason", "a\nb"], "", 1);
	assert.equal(invoke([...bring, 54]).body, "π\n");
	invoke([...bring, 54], "", 1);
	assert.equal(
		invoke(["version", id, "--revision", 54]).body,
		`${"π\n".repeat(52)}new`,
	);
	assert.equal(invoke(["history", id]).entries[0].source, 2);
	assert.equal(invoke(["history", id]).entries[0].reason, "revert");
	assert.equal(
		invoke(["revert", id, "--to", 54, "--revision", 55]).revision,
		56,
	);
});
