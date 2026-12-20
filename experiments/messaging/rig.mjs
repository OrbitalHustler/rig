// Disposable CLI. One command, one read-only lookup, one daemon connection.
import assert from "node:assert/strict";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { client, home } from "./client.mjs";

const [op, rig, clientUserMessageId] = process.argv.slice(2);
const db = new DatabaseSync("/fixture/pages.sqlite", { readOnly: true });
assert.equal(db.prepare("PRAGMA user_version").get().user_version, 6);
const link = db
	.prepare(`SELECT session,cwd,root FROM conversations JOIN pages ON pages.id=page
 WHERE rig=? AND provider='codex' AND session IS NOT NULL AND deleted IS NULL`)
	.get(rig);
db.close();
assert.ok(link, "no linked Codex session");
assert.equal(link.root, realpathSync(home));
const threadId = link.session;
const { call } = await client();
const { thread: t } = await call("thread/read", {
	threadId,
	includeTurns: op === "read",
});
assert.equal(t.id, threadId);
assert.equal(t.sessionId, threadId);
assert.equal(t.cwd, link.cwd);
assert.equal(t.ephemeral, false);
assert.ok(!t.parentThreadId && !t.forkedFromId);
assert.equal(realpathSync(t.path), t.path);
assert.ok(
	t.path.startsWith(`${home}/sessions/`) &&
		t.path.endsWith(`-${threadId}.jsonl`) &&
		statSync(t.path).size > 0,
);
let output;
if (op === "send" || op === "drop") {
	assert.ok(["idle", "active"].includes(t.status.type), t.status.type);
	const text = readFileSync(0, "utf8");
	assert.ok(text.trim());
	const { queuedSubmission: q } = await call("thread/queue/add", {
		threadId,
		clientUserMessageId,
		input: [{ type: "text", text }],
	});
	assert.equal(q.clientUserMessageId, clientUserMessageId);
	output = { threadId, clientUserMessageId, accepted: q.id };
} else if (op === "status") {
	const { data, nextCursor } = await call("thread/queue/list", { threadId });
	output = {
		threadId,
		status: t.status,
		queue: data.map(({ id, clientUserMessageId }) => ({
			id,
			clientUserMessageId,
		})),
		nextCursor,
	};
} else {
	assert.equal(op, "read");
	output = {
		threadId,
		turns: t.turns.map(({ id, status, items }) => ({
			id,
			status,
			clientId: items.find((i) => i.type === "userMessage")?.clientId,
			answer: items.findLast((i) => i.type === "agentMessage")?.text,
		})),
	};
}
process.stdout.write(`${JSON.stringify(output)}\n`, () => process.exit());
