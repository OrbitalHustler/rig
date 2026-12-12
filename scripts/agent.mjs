import { spawn } from "node:child_process";
import { appendFileSync, existsSync, watch, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const sessionId = "fixture";
const log = (event) =>
	appendFileSync(
		process.env.RIG_LOG,
		`${JSON.stringify({ event, pid: process.pid })}\n`,
	);
const send = (...messages) =>
	process.stdout.write(
		messages
			.map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
			.join(""),
	);
const update = (update) =>
	send({ method: "session/update", params: { sessionId, update } });
const chunk = (text) =>
	update({
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text },
	});
let prompt;
let permission = 100;
let pending;
const cancelled = new Set();
const options = [
	{ optionId: "yes", kind: "allow_once", name: "Allow once" },
	{ optionId: "no", kind: "reject_once", name: "Deny" },
];
let scenario;
let mode = "default";
function finish(stopReason = "end_turn") {
	send({ id: prompt, result: { stopReason } });
	prompt = undefined;
}
function checkpoint(name, action) {
	const watcher = watch(".", check);
	function check() {
		if (existsSync(name)) {
			watcher.close();
			action();
		}
	}
	check();
}
function ask() {
	const toolCall = {
		toolCallId: "write",
		title: "Write note.txt",
		rawInput: { path: "note.txt" },
		status: "pending",
	};
	update({ sessionUpdate: "tool_call", ...toolCall });
	pending = ++permission;
	send({
		id: pending,
		method: "session/request_permission",
		params: {
			sessionId,
			toolCall,
			options,
		},
	});
	chunk("Awaiting your decision.");
	if (scenario === "crash") checkpoint("exit", () => process.exit(7));
}
for await (const line of createInterface({ input: process.stdin })) {
	const { id, method, params, result } = JSON.parse(line);
	log(method ?? "decision");
	switch (method) {
		case "initialize":
			if (params.protocolVersion !== 1) process.exit(1);
			send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
			break;
		case "session/new": {
			if (params.cwd !== process.cwd()) process.exit(2);
			const child = spawn(
				process.execPath,
				["-e", "setInterval(() => {}, 60000)"],
				{
					stdio: "ignore",
				},
			);
			writeFileSync("child", String(child.pid));
			// The effective mode can change in the same read as session creation.
			const current = (sessionId, currentModeId) => ({
				method: "session/update",
				params: {
					sessionId,
					update: { sessionUpdate: "current_mode_update", currentModeId },
				},
			});
			send(
				{
					id,
					result: {
						sessionId,
						modes: {
							currentModeId: "auto",
							availableModes: [
								{ id: mode, name: "Default" },
								{ id: "auto", name: "Auto" },
							],
						},
					},
				},
				current(sessionId, mode),
				current("foreign", "auto"),
			);
			break;
		}
		case "session/set_mode":
			if (existsSync("fallback")) {
				process.stdout.cork();
				update({ sessionUpdate: "current_mode_update", currentModeId: mode });
				send({ id, result: {} });
				process.stdout.uncork();
				break;
			}
			mode = params.modeId;
			send({ id, result: {} });
			break;
		case "session/prompt":
			if (prompt !== undefined) process.exit(3);
			prompt = id;
			scenario = params.prompt[0].text;
			if (["permission", "crash"].includes(scenario)) ask();
			else if (scenario === "hold") chunk("First chunk");
			else {
				process.stdout.cork();
				chunk(mode === "auto" ? "Auto: " : "Echo: ");
				chunk(scenario);
				finish();
				process.stdout.uncork();
			}
			break;
		case "session/cancel":
			if (prompt === undefined) break;
			if (pending !== undefined) {
				cancelled.add(pending);
				pending = undefined;
			}
			if (scenario === "hold") {
				writeFileSync("cancelled", "");
				checkpoint("release", () => {
					process.stdout.cork();
					chunk("STALE");
					finish("cancelled");
					process.stdout.uncork();
				});
			} else finish("cancelled");
			break;
		case undefined: {
			const outcome = result?.outcome;
			if (
				outcome?.outcome === "cancelled" &&
				outcome.optionId === undefined &&
				cancelled.delete(id)
			) {
				log("cancelled");
				break;
			}
			if (
				pending === undefined ||
				id !== pending ||
				outcome?.outcome !== "selected"
			)
				process.exit(3);
			const choice = options.find(
				(option) => option.optionId === outcome.optionId,
			);
			if (!choice) process.exit(3);
			pending = undefined;
			log(choice.kind);
			const allowed = choice.kind === "allow_once";
			if (allowed) writeFileSync("note.txt", "approved");
			update({
				sessionUpdate: "tool_call_update",
				toolCallId: "write",
				status: allowed ? "completed" : "failed",
			});
			chunk(allowed ? " Saved." : " Denied.");
			finish();
			break;
		}
		default:
			send({ id, error: { code: -32601, message: "Unsupported" } });
	}
}
