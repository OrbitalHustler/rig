import { spawn } from "node:child_process";
import { appendFileSync, existsSync, watch, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const sessionId = "fixture";
const log = (event) =>
	appendFileSync(
		process.env.RIG_LOG,
		`${JSON.stringify({ event, pid: process.pid })}\n`,
	);
const send = (message) =>
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (update) =>
	send({ method: "session/update", params: { sessionId, update } });
const chunk = (text) =>
	update({
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text },
	});
let prompt;
let permission = 100;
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
	send({
		id: ++permission,
		method: "session/request_permission",
		params: {
			sessionId,
			toolCall,
			options: [
				{ optionId: "yes", kind: "allow_once", name: "Allow once" },
				{ optionId: "no", kind: "reject_once", name: "Deny" },
			],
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
			send({
				id,
				result: {
					sessionId,
					modes: {
						currentModeId: mode,
						availableModes: [
							{ id: mode, name: "Default" },
							{ id: "auto", name: "Auto" },
						],
					},
				},
			});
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
			if (id !== permission) process.exit(3);
			if (result.outcome.outcome === "cancelled") {
				log("cancelled");
				break;
			}
			const allowed = result.outcome.optionId === "yes";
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
