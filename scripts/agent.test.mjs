import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const prompt = (id) => ({
	id,
	method: "session/prompt",
	params: { prompt: [{ type: "text", text: "permission" }] },
});
const hold = {
	id: 2,
	method: "session/prompt",
	params: { prompt: [{ type: "text", text: "hold" }] },
};
const choice = (optionId, outcome = "selected", id = 101) => ({
	id,
	result: { outcome: { outcome, optionId } },
});
const cancel = { method: "session/cancel" };
function exercise(t, frames) {
	const cwd = mkdtempSync(join(tmpdir(), "rig-agent-"));
	t.after(() => rmSync(cwd, { force: true, recursive: true }));
	const result = spawnSync(process.execPath, [resolve("scripts/agent.mjs")], {
		cwd,
		env: { RIG_LOG: join(cwd, "agent.log") },
		input: frames
			.map((frame) => JSON.stringify({ jsonrpc: "2.0", ...frame }))
			.join("\n"),
		encoding: "utf8",
		timeout: 3000,
	});
	assert.equal(existsSync(join(cwd, "note.txt")), false);
	return result;
}
for (const [name, frames] of [
	["overlapping prompts", [hold, choice("yes")]],
	["unknown option", [choice("invalid")]],
	["malformed selection", [choice("no", "wrong")]],
	["replayed approval", [choice("no"), hold, choice("yes")]],
	["late approval", [cancel, hold, choice("yes")]],
]) {
	test(`reject ${name}`, (t) => {
		const result = exercise(t, [prompt(1), ...frames]);
		assert.equal(result.status, 3, result.stdout);
		assert.doesNotMatch(result.stdout, /"id":2,"result"/);
	});
}
test("late cancellation response leaves the next decision intact", (t) => {
	const result = exercise(t, [
		prompt(1),
		cancel,
		prompt(2),
		choice(undefined, "cancelled"),
		choice("no", "selected", 102),
	]);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /"id":2,"result":{"stopReason":"end_turn"}/);
});
