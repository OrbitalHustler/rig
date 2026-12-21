import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";

test("discover and replay a verified inclusive turn range", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "r"));
	const root = join(home, ".codex");
	const control = join(root, "app-server-control");
	const cwd = join(home, "nodes/1");
	for (const dir of [control, cwd, join(root, "sessions")])
		mkdirSync(dir, { recursive: true });
	const id = crypto.randomUUID(),
		threadId = crypto.randomUUID();
	const path = join(
		root,
		"sessions",
		`rollout-2026-01-02T03-04-05-${threadId}.jsonl`,
	);
	writeFileSync(path, "saved");
	const file = join(home, "pages.sqlite");
	const db = new DatabaseSync(file);
	db.exec(`PRAGMA user_version=6;
CREATE TABLE pages(id INTEGER PRIMARY KEY,title TEXT,deleted INTEGER);
CREATE TABLE conversations(number INTEGER PRIMARY KEY,rig TEXT UNIQUE,page INTEGER,cwd TEXT,provider TEXT,root TEXT,session TEXT,account TEXT,nonce TEXT,pin TEXT);
INSERT INTO pages VALUES(1,'Page',NULL);`);
	const bind = db.prepare(
		"INSERT INTO conversations(rig,page,cwd,provider,root,session,account) VALUES(?,1,'nodes/1','codex',?,?,'')",
	);
	bind.run(id, root, threadId);
	const original = readFileSync(file);
	const http = createServer();
	const { wsServer: Server } = createRequire(import.meta.url)(
		"playwright-core/lib/utilsBundle",
	);
	const server = new Server({ server: http });
	t.after(() => {
		for (const s of server.clients) s.terminate();
		server.close();
		http.close();
		db.close();
		rmSync(home, { recursive: true, force: true });
	});
	const turn = (id) => ({
		id,
		status: "completed",
		items: [
			{
				id: "u",
				type: "userMessage",
				clientId: "key",
				content: [
					{ type: "text", text: "a" },
					{ type: "text", text: "bc" },
				],
			},
			{ id: "p", type: "agentMessage", phase: "commentary", text: "working" },
			{ id: "t", type: "commandExecution", text: "private" },
			{ id: "a", type: "agentMessage", phase: "final_answer", text: id },
		],
	});
	const history = ["before", "z", "mid", "a", "after"].map(turn);
	const headers = () => history.map(({ id, status }) => ({ id, status }));
	let fault = "";
	let completion = 1797809916;
	const fetched = [];
	server.on("connection", (socket) => {
		let reading = false;
		socket.on("message", (bytes) => {
			const { id, method, params: p } = JSON.parse(bytes);
			const send = (result) => socket.send(JSON.stringify({ id, result }));
			if (method === "initialize") return send({ codexHome: root });
			if (method === "initialized") return;
			assert.equal(p.threadId, threadId);
			if (method === "thread/read") {
				return send({
					thread: {
						cwd,
						path,
						ephemeral: false,
						id: threadId,
						sessionId:
							reading && fault === "redirect" ? crypto.randomUUID() : threadId,
						status: { type: "idle" },
						turns: p.includeTurns ? history : [],
					},
				});
			}
			assert.equal(p.sortDirection, "asc");
			const page = (rows) => {
				const start = p.cursor === null ? 0 : Number(p.cursor.slice(1));
				return {
					data: rows.slice(start, start + 2),
					nextCursor: start + 2 < rows.length ? `c${start + 2}` : null,
				};
			};
			if (method === "thread/turns/list") {
				assert.equal(p.itemsView, "notLoaded");
				const rows = headers();
				rows[0].completedAt = null;
				rows[1].completedAt = "123";
				rows[2].completedAt = reading && fault === "timing" ? null : completion;
				rows[3].completedAt = -1;
				rows[4].completedAt = 0;
				if (rows[5]) rows[5].completedAt = 1797809917;
				if (reading && fault === "revert") rows.splice(3);
				const result = page(rows);
				if (fault === "cycle" && p.cursor === "c4") result.nextCursor = "c2";
				return send({
					...result,
					itemsRevision: reading && fault === "changed" ? "changed" : "same",
				});
			}
			assert.equal(method, "thread/items/list");
			reading = true;
			fetched.push(p.turnId);
			const result = page(
				history
					.find((h) => h.id === p.turnId)
					.items.map((item) => ({ turnId: p.turnId, item })),
			);
			if (p.cursor) {
				if (fault === "lost") return socket.terminate();
				if (fault === "missing") delete result.nextCursor;
				if (fault === "wrong") result.data[0].turnId = "after";
				if (fault === "deferred") result.data[0].outputDeferred = true;
				if (fault === "overlap") result.data[0].item = history[0].items[0];
				if (fault === "delete" || fault === "replace") {
					unlinkSync(path);
					if (fault === "replace") writeFileSync(path, "replaced");
					fault = "";
				}
			}
			return send(result);
		});
	});
	http.listen(join(control, "app-server-control.sock"));
	await once(http, "listening");
	const cli = async (op, ...args) =>
		JSON.parse(
			(
				await promisify(execFile)(
					"target/debug/rig",
					["conversation", op, id, "--profile", home, ...args],
					{ env: { HOME: home }, timeout: 8000 },
				)
			).stdout,
		);
	const range = (first = "z", last = "a", ...args) =>
		cli("range", "--from", first, "--through", last, ...args);
	const refused = (promise) =>
		assert.rejects(promise, (error) => {
			assert.equal(error.code, 1);
			assert.deepEqual(Object.keys(JSON.parse(error.stdout)), ["error"]);
			return true;
		});
	const expected = headers();
	expected[2].completedAt = 1797809916;
	assert.deepEqual(await cli("turns"), { id, threadId, turns: expected });
	const read = await cli("read");
	const result = await range();
	assert.deepEqual(fetched, ["z", "z", "mid", "mid", "a", "a"]);
	assert.deepEqual(result.turns, read.turns.slice(1, 4));
	assert.deepEqual(
		result.turns[0].messages.map((m) => m.role),
		["user", "assistant", "assistant"],
	);
	assert.deepEqual((await range("mid", "mid")).turns, [read.turns[2]]);
	assert.match(result.fingerprint, /^v1:.+/);
	const replay = () => range("z", "a", "--fingerprint", result.fingerprint);
	history.push({ ...turn("new"), status: "inProgress" });
	assert.deepEqual((await cli("turns")).turns.at(-1), {
		id: "new",
		status: "inProgress",
	});
	assert.deepEqual(await replay(), result);
	completion = null;
	assert.deepEqual(await replay(), result);
	completion = 1797809916;
	const middle = history[2];
	middle.items[3].text = "MID";
	await refused(replay());
	middle.items = turn("mid").items;
	const parts = middle.items[0].content;
	parts[0].text = "ab";
	parts[1].text = "c";
	await refused(replay());
	middle.items = turn("mid").items;
	for (const status of ["failed", "inProgress", "interrupted"]) {
		middle.status = status;
		await refused(range());
	}
	middle.status = "completed";
	for (const bounds of [
		["a", "z"],
		["gone", "a"],
		["z", "gone"],
		["z", "new"],
		["z", "a", "--fingerprint", ""],
	])
		await refused(range(...bounds));
	history.push(turn("a"));
	await refused(range());
	await refused(cli("turns"));
	history.pop();
	for (fault of [
		"timing",
		"changed",
		"redirect",
		"revert",
		"lost",
		"missing",
		"wrong",
		"overlap",
		"deferred",
		"cycle",
		"replace",
		"delete",
	])
		await refused(range());
	await refused(cli("turns"));
	writeFileSync(path, "saved");
	assert.deepEqual(await replay(), result);
	assert.deepEqual(readFileSync(file), original);
	bind.run(crypto.randomUUID(), root, threadId);
	await refused(range());
	await refused(cli("turns"));
});
