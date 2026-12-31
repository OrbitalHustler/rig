import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { expect } from "@playwright/test";
import { Disconnected, relay } from "./core.cjs";
import { serve, status } from "./fixture-core.mjs";
import { desktop, sharedDaemon } from "./fixture-pages.mjs";

const bundle = mkdtempSync("/tmp/rig-server-");
const binary = (name) => join(bundle, "target/debug", name);
after(() => rmSync(bundle, { recursive: true, force: true }));
before(() => {
	const arch = { x64: "x86_64", arm64: "aarch64" }[process.arch];
	execFileSync("tar", [
		"-xzf",
		resolve(`target/rig-server-linux-${arch}.tar.gz`),
		"-C",
		bundle,
	]);
});

function connect(home, id, exe = binary("rig")) {
	const child = spawn(exe, ["connect", "--profile", home], {
		env: { HOME: home },
		stdio: ["pipe", "pipe", "ignore"],
	});
	return relay(child, id, () => {});
}
function profile(t) {
	const home = mkdtempSync("/tmp/rig-machine-");
	t.after(() => rmSync(home, { recursive: true, force: true }));
	return home;
}
async function machine(t) {
	const home = mkdtempSync("/tmp/rig-machine-");
	let service, stopped;
	async function restart() {
		if (service) {
			service.kill();
			await stopped;
		}
		service = spawn(
			binary("rig-core"),
			["serve", "--profile", home, "--headless"],
			{ env: { HOME: home }, stdio: ["ignore", "ignore", "inherit"] },
		);
		stopped = once(service, "exit");
		const deadline = performance.now() + 4000;
		while (status(home, binary("rig")) !== service.pid) {
			assert.ok(performance.now() < deadline, "headless Core startup");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}
	await restart();
	t.after(async () => {
		service.kill();
		await stopped;
	});
	const daemon = await sharedDaemon(t, home);
	daemon.queue = [];
	daemon.add = (params, reply) => {
		const queuedSubmission = { ...params, id: crypto.randomUUID() };
		daemon.queue.push(queuedSubmission);
		reply({ queuedSubmission });
	};
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const probe = connect(home, null);
	assert.ok(await probe.ready);
	await assert.rejects(probe.request({ op: "snapshot" }), Disconnected);
	await probe.stop();
	return { home, id: probe.identity, daemon, restart };
}

test("desktop Core refuses relay access", { timeout: 6000 }, async (t) => {
	const home = mkdtempSync("/tmp/rig-machine-");
	const core = serve(home);
	t.after(async () => {
		await core.stop();
		rmSync(home, { recursive: true, force: true });
	});
	const session = connect(home, null, "target/debug/rig");
	assert.equal(await session.ready, false);
});
test("headless profiles keep node 1 and its conversation isolated across reconnects", {
	timeout: 20000,
}, async (t) => {
	const a = await machine(t);
	const b = await machine(t);
	assert.notEqual(a.id, b.id);
	const wrong = connect(b.home, a.id);
	assert.equal(await wrong.ready, false);
	for (const m of [a, b]) {
		const s = connect(m.home, m.id);
		try {
			assert.ok(await s.ready);
			await s.request({
				op: "create",
				treeVersion: 0,
				token: "first",
				parent: null,
			});
			const [page] = (await s.request({ op: "snapshot" })).tree.pages;
			assert.equal(page.id, 1);
			await s.request({ op: "save", page: { ...page, title: m.id } });
			const key = crypto.randomUUID(),
				edit = crypto.randomUUID();
			await s.request({ op: "organize", action: "create", rig: key, node: 1 });
			await s.request({ op: "nodeDraft", request: key, edit, text: "Hello" });
			const result = await s.request({
				op: "conversation",
				page: 1,
				request: {
					action: "write",
					key,
					edit,
					text: "Hello",
					acknowledged: [],
					choice: { provider: "codex" },
				},
			});
			assert.equal(m.daemon.threads.size, 1, JSON.stringify(result));
			assert.equal(result.rows.length, 1);
			m.row = result.rows[0];
		} finally {
			await s.stop();
		}
	}
	await expect
		.poll(() => [a.daemon.queue.length, b.daemon.queue.length])
		.toEqual([1, 1]);
	assert.notDeepEqual(a.row, b.row);
	for (const m of [b, a]) {
		const s = connect(m.home, m.id);
		try {
			assert.ok(await s.ready);
			const snapshot = await s.request({ op: "snapshot" });
			assert.equal(snapshot.tree.pages[0].title, m.id);
			const result = await s.request({
				op: "conversation",
				page: 1,
				request: { action: "list" },
			});
			assert.deepEqual(
				result.rows.map((r) => r.key),
				[m.row.key],
			);
			assert.ok(m.row.key);
			assert.equal(m.daemon.threads.size, 1);
		} finally {
			await s.stop();
		}
	}
});

test("switch the whole desktop and reopen the selected machine", {
	timeout: 30000,
}, async (t) => {
	const m = await machine(t);
	const d = desktop(t);
	const original = process.env.PATH;
	const bin = profile(t);
	writeFileSync(
		join(bin, "ssh"),
		'#!/bin/sh\ncase "$*" in *action=prepare*) echo present; exit;; esac\n[ ! -f "$HOME/drop" ] || exit 1\necho $$ > "$HOME/relay.pid"\nexec "' +
			binary("rig") +
			'" connect --profile "' +
			m.home +
			'"\n',
		{ mode: 0o700 },
	);
	process.env.PATH = `${bin}:${original}`;
	t.after(() => {
		process.env.PATH = original;
	});
	const env = { HOME: d.home, PATH: process.env.PATH };
	const cli = (...args) =>
		JSON.parse(
			execFileSync("target/debug/rig", ["machine", ...args], {
				env,
				timeout: 5000,
			}),
		);

	let w = await d.launch();
	const picker = () => w.getByLabel("Rig machine", { exact: true });
	const title = () => w.getByRole("textbox", { name: "Node title" });
	async function select(name) {
		const next = d.nextWindow();
		await picker().selectOption({ label: name });
		w = await next;
		await expect(picker()).toHaveValue(name);
	}
	await expect(w.getByRole("button", { name: "Rig windows" })).toBeVisible();
	await expect(picker()).toHaveCount(0);
	assert.equal(cli("add", "work").identity, m.id);
	assert.deepEqual(cli("ls").machines, ["work"]);
	await expect(picker()).toHaveValue("Local");
	await d.create();
	await title().fill("Laptop");
	await select("work");
	await w.getByRole("button", { name: "New node" }).first().click();
	await title().fill("Server");
	await select("Local");
	await expect(title()).toHaveValue("Laptop");
	await select("work");
	await expect(title()).toHaveValue("Server");
	await d.windowShot(w, "server-narrow");
	const native = await d.native(w);
	assert.equal(
		await native.evaluate((win) => win.webContents.session.isPersistent()),
		false,
	);
	await native.evaluate((win) => win.setSize(1280, 800));
	await expect.poll(() => w.evaluate(() => window.innerWidth)).toBe(1280);
	await d.windowShot(w, "server");
	const key = await w.evaluate(async () => {
		const canvas = document.createElement("canvas");
		const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), (c) =>
			c.charCodeAt(0),
		);
		return window.pages.screenshot("save", bytes);
	});
	assert.match(
		await w.evaluate((id) => window.pages.screenshot("preview", id), key),
		/^data:image\/png/,
	);
	assert.equal(existsSync(join(m.home, "screenshots", `${key}.png`)), true);
	assert.equal(
		existsSync(join(d.home, "profile", "screenshots", `${key}.png`)),
		false,
	);
	const cwd = join(m.home, "nodes", "1");
	mkdirSync(cwd, { recursive: true });
	writeFileSync(join(cwd, "test.html"), "<p>remote</p>");
	const mount = await w.evaluate(
		(dir) => window.pages.preview("mount", "test.html", dir),
		cwd,
	);
	assert.match(mount.src, /^rig-preview:/);
	assert.equal(
		await w.evaluate(
			(dir) => window.pages.preview("mount", "../../outside.html", dir),
			cwd,
		),
		undefined,
	);
	const dialog = await d.evaluateHandle(({ dialog }) => dialog);
	const upload = join(d.home, "upload.txt");
	const download = join(d.home, "download.txt");
	writeFileSync(upload, "Round trip");
	await dialog.evaluate(
		(api, [upload, download]) => {
			api.showOpenDialog = async () => ({ filePaths: [upload] });
			api.showSaveDialog = async () => ({ filePath: download });
		},
		[upload, download],
	);
	const button = (name) => w.getByRole("button", { name, exact: true });
	if (await button("Show files").isVisible())
		await button("Show files").click();
	await button("Upload file").click({ timeout: 4000 });
	await expect(w.getByText("Uploaded", { exact: true })).toBeVisible();
	assert.equal(readFileSync(join(cwd, "upload.txt"), "utf8"), "Round trip");
	await w
		.getByText("upload.txt", { exact: true })
		.first()
		.click({ timeout: 5000 });
	if (await button("Show files").isVisible())
		await button("Show files").click();
	await button("Download file").click({ timeout: 4000 });
	await expect(w.getByText("Downloaded", { exact: true })).toBeVisible();
	assert.equal(readFileSync(download, "utf8"), "Round trip");
	await w
		.getByRole("button", { name: "Note", exact: true })
		.first()
		.click({ timeout: 4000 });
	// Both profiles have node 1. A document edit must travel through the
	// selected relay, including when a new renderer later reopens the node.
	const click = (name) =>
		w.getByRole("button", { name, exact: true }).click({ timeout: 5000 });
	const document = () => w.getByRole("dialog", { name: "Living document" });
	const history = () =>
		w.evaluate(() => window.pages.living({ node: 1, after: 0 }));
	await click("Living document");
	await click("＋ Add section");
	await w.getByLabel("Section title").fill("Timeline");
	await w.getByLabel("Section Markdown").fill("Recorded on the remote host");
	await click("Save section");
	await expect(document()).toContainText("Recorded on the remote host");
	await document().getByRole("button", { name: "Close", exact: true }).click();
	const peer = connect(m.home, m.id);
	try {
		assert.ok(await peer.ready);
		const events = await peer.request({ op: "living", node: 1, after: 0 });
		assert.equal(events.length, 1);
		assert.deepEqual(await history(), events);
	} finally {
		await peer.stop();
	}
	writeFileSync(join(d.home, "drop"), "");
	process.kill(
		Number(readFileSync(join(d.home, "relay.pid"), "utf8")),
		"SIGTERM",
	);
	await expect(w.locator("footer")).toContainText("Reconnecting");
	await title().fill("Offline edit");
	await select("Local");
	await expect(title()).toHaveValue("Laptop");
	assert.deepEqual(await history(), []);
	assert.equal(existsSync(join(d.home, "profile", ".machines")), false);
	rmSync(join(d.home, "drop"));
	await select("work");
	await expect(title()).toHaveValue("Offline edit");
	await expect(w.locator("footer")).toContainText("Saved");
	await d.close();
	w = await d.launch();
	await expect(picker()).toHaveValue("work");
	await expect(title()).toHaveValue("Offline edit");
	await click("Living document");
	await expect(document()).toContainText("Recorded on the remote host");
	await document().getByRole("button", { name: "Close", exact: true }).click();
	await d.close();
});

test("an accepted turn survives a lost relay reply without a second submission", {
	timeout: 15000,
}, async (t) => {
	const m = await machine(t);
	const s = connect(m.home, m.id);
	assert.ok(await s.ready);
	t.after(() => s.stop());
	await s.request({
		op: "create",
		treeVersion: 0,
		token: "first",
		parent: null,
	});
	const conversation = (request) =>
		s.request({ op: "conversation", page: 1, request });
	const { preview } = await conversation({
		action: "preview",
		provider: "codex",
	});
	const { rows } = await conversation({
		action: "start",
		preview,
		acknowledged: [],
	});
	assert.equal(rows[0].key, preview.key);
	const rig = preview.key;
	const client = crypto.randomUUID();
	const text = "Only once";
	const accepted = Promise.withResolvers();
	const starts = [];
	m.daemon.start = (params, reply) => {
		starts.push(params.clientUserMessageId);
		const turn = {
			id: crypto.randomUUID(),
			status: "completed",
			completedAt: 12,
			items: [
				{
					type: "userMessage",
					clientId: params.clientUserMessageId,
					content: params.input,
				},
			],
		};
		m.daemon.threads.get(params.threadId).turns.push(turn);
		accepted.resolve(() => reply({ turn }));
	};
	await s.request({
		op: "act",
		rig,
		request: { kind: "edit", replyTo: null, text, revision: null },
	});
	const sending = s.request({
		op: "act",
		rig,
		request: { kind: "send", replyTo: null, client, text, mode: "Now" },
	});
	const release = await Promise.race([
		accepted.promise,
		sending.then((result) => assert.fail(JSON.stringify(result))),
	]);
	const lost = assert.rejects(sending, Disconnected);
	await s.stop();
	await lost;
	release();
	const next = connect(m.home, m.id);
	try {
		assert.ok(await next.ready);
		const check = await next.request({
			op: "act",
			rig,
			request: { kind: "read", client },
		});
		assert.equal(check.outcome, "applied", JSON.stringify(check));
		assert.deepEqual(starts, [client]);
		await next.stop();
		const thread = [...m.daemon.threads.values()][0];
		thread.status = { type: "active", activeFlags: [] };
		thread.turns[0].status = "inProgress";
		thread.turns[0].completedAt = null;
		for (let i = 0; i < 2; i++) {
			await m.restart();
			const view = connect(m.home, m.id);
			try {
				assert.ok(await view.ready);
				const receipt = await view.request({
					op: "act",
					rig,
					request: { kind: "read", client },
				});
				assert.equal(receipt.outcome, "applied");
				assert.deepEqual(starts, [client]);
				const list = JSON.parse(
					execFileSync(
						binary("rig"),
						["conversation", "list", "--profile", m.home],
						{ env: { HOME: m.home } },
					),
				);
				assert.equal(list.conversations.length, 1);
			} finally {
				await view.stop();
			}
		}
	} finally {
		await next.stop();
	}
});

test("packaged server runs isolated title and summary readers without a Node helper", async (t) => {
	const m = await machine(t);
	const s = connect(m.home, m.id);
	t.after(() => s.stop());
	assert.ok(await s.ready);
	assert.equal(existsSync(binary("node")), false);
	const other = connect(m.home, m.id);
	t.after(() => other.stop());
	assert.ok(await other.ready);
	const owner = crypto.randomUUID();
	const note = (edit) => s.request({ op: "note", owner, edit });
	assert.deepEqual(await note(), { revision: 0, body: "" });
	await note({ revision: 0, body: "keep" });
	await assert.rejects(
		other.request({ op: "note", owner, edit: { revision: 0, body: "stale" } }),
	);
	assert.deepEqual(await note(), { revision: 1, body: "keep" });
	mkdirSync(join(m.home, ".local/bin"), { recursive: true });
	const bin = join(m.home, ".local/bin/codex");
	copyFileSync("tests/keeper/fixture.cjs", bin);
	chmodSync(bin, 0o700);
	const step = (name) =>
		writeFileSync(join(m.home, ".codex/auth.json"), JSON.stringify(name));
	step("review");
	assert.deepEqual(
		await s.request({ op: "summarizeNode", data: { locked: true } }),
		{ summary: "Take the eastern crossing in winter.", title: null },
	);
	step("node");
	assert.deepEqual(
		await s.request({
			op: "suggestTitles",
			data: {
				hint: "Include winter",
				previous: [],
				evidence: { title: "Ferry plan" },
			},
		}),
		["Winter route", "East crossing", "Extra"],
	);
});
