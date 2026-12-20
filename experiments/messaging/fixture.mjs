import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

if (
	process.env.RIG_FIXTURE !== "messaging" ||
	process.cwd() !== "/fixture/work"
)
	throw Error("use run.py");
export function run(...args) {
	return execFileSync(args.shift(), args, {
		encoding: "utf8",
		timeout: 12000,
	}).trim();
}
export async function until(check, label, ms = 12000) {
	const end = Date.now() + ms;
	do {
		const result = await check();
		if (result) return result;
		await delay(100);
	} while (Date.now() < end);
	throw Error(`timeout ${label}`);
}
export function screen() {
	return run("tmux", "capture-pane", "-p");
}
export function attach(...args) {
	run("tmux", "new-session", "-d", "-x", "130", "-y", "35", ...args);
}
export const seen = [];
export const holds = new Map();
export const background = Promise.withResolvers();
export const restart = Promise.withResolvers();
export const gate = Promise.withResolvers();
const server = createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	const data = JSON.parse(body || "{}");
	const last = JSON.stringify(
		(data.input ?? []).findLast((m) => m.role === "user"),
	);
	const marker = last?.match(/RIG[a-z]+/)?.[0];
	if (!marker) return res.writeHead(404).end();
	console.log("model", marker);
	seen.push(marker);
	if (holds.has(marker)) await holds.get(marker);
	if (marker === "RIGbackground") await background.promise;
	if (marker === "RIGrestart") await restart.promise;
	if (marker === "RIGhold") await gate.promise;
	const text = `answer-${marker}`;
	const id = `msg_${seen.length}`;
	res.writeHead(200, { "Content-Type": "text/event-stream" });
	const item = {
		type: "message",
		id,
		role: "assistant",
		content: [{ type: "output_text", text }],
	};
	const response = { id: `resp_${seen.length}` };
	for (const event of [
		{ type: "response.created", response },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: { ...response, status: "completed", output: [item] },
		},
	])
		res.write(`data: ${JSON.stringify(event)}\n\n`);
	res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
server.unref();
export const url = `http://127.0.0.1:${server.address().port}`;
