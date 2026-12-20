import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { _electron, expect } from "@playwright/test";

assert.equal(process.cwd(), "/app");
assert.equal(process.env.HOME, "/fixture");
const profile = "/fixture/profile";
assert.equal(process.env.RIG_PROFILE, profile);
const root = "/fixture/.codex";

const rig = "/app/target/debug/rig";
const model = createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	const data = JSON.parse(body || "{}");
	if (!data.input) return res.writeHead(404).end();
	const item = await respond(data.input, req.headers["thread-id"]);
	res.writeHead(200, { "Content-Type": "text/event-stream" });
	const response = { id: `resp_${crypto.randomUUID()}` };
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
model.listen(0, "127.0.0.1");
await once(model, "listening");
mkdirSync(root);
writeFileSync(
	`${root}/config.toml`,
	`approval_policy = "never"
sandbox_mode = "danger-full-access"
model_provider = "fixture"
model = "gpt-5"
check_for_update_on_startup = false
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${model.address().port}/v1"
wire_api = "responses"
[projects."/fixture/profile/nodes/1"]
trust_level = "trusted"
`,
);
function daemon(cmd) {
	return JSON.parse(
		execFileSync("codex", ["app-server", "daemon", cmd], { timeout: 12000 }),
	);
}
daemon("start");
console.log("Codex", daemon("version").appServerVersion);
const app = await _electron.launch({
	executablePath: "/app/node_modules/electron/dist/electron",
	args: ["--ozone-platform=headless", "--disable-gpu", "desktop/main.cjs"],
	env: process.env,
	chromiumSandbox: true,
	timeout: 10000,
});
const win = await app.firstWindow({ timeout: 5000 });
win.setDefaultTimeout(5000);
await app.evaluate(({ BrowserWindow }) =>
	BrowserWindow.getAllWindows()[0].setSize(1120, 760),
);
await expect
	.poll(() => win.evaluate(() => [innerWidth, innerHeight]))
	.toEqual([1120, 760]);
const button = (name) => win.getByRole("button", { name, exact: true }).first();
await button("New page").click();
const title = win.getByRole("textbox", { name: "Page title" });
await title.fill("Frame budget");
await button("New Codex").click();
await button("Start Codex").click();
await expect(win.getByText(/Conversation added/)).toBeVisible();

const execute = promisify(execFile);
async function cli(...args) {
	const { stdout } = await execute(
		rig,
		["conversation", ...args, "--profile", profile],
		{ timeout: 10000 },
	);
	return JSON.parse(stdout);
}
const initial = (await cli("list")).conversations;
const [lead] = initial;
assert.deepEqual(initial, [
	{ id: lead.id, number: 1, page: 1, title: "Frame budget" },
]);
await win.screenshot({ path: "/screens/coordinator.png" });

function task(prompt, answer) {
	return {
		prompt,
		answer,
		key: crypto.randomUUID(),
		started: Promise.withResolvers(),
		release: Promise.withResolvers(),
	};
}
const draw = task("Count draw calls", "420 draw calls");
const texture = task("Measure texture memory", "64 MiB of textures");
const follow = task(
	"Count draw calls after batching",
	"105 batched draw calls",
);
const workers = [draw, texture].map((job) => ({
	job,
	id: crypto.randomUUID(),
}));
const [batcher] = workers;
const kickoff = task(
	"Investigate frame cost with two workers",
	"Both results received. Waiting for batching.",
);
const ack = "Batching result received.";
const command = `${rig} conversation`;

function checkLink(result, link) {
	assert.equal(result.id, link.id);
	assert.equal(result.threadId, link.threadId);
}
function queued(result, link, job) {
	checkLink(result, link);
	assert.equal(result.delivery, "queued");
	assert.equal(result.clientId, job.key);
	assert.ok(result.queueId);
}
function history(result, link, ...jobs) {
	checkLink(result, link);
	assert.equal(result.turns.length, jobs.length);
	for (const [i, { prompt, answer, key }] of jobs.entries()) {
		const turn = result.turns[i];
		assert.ok(turn.id);
		assert.equal(turn.status, "completed");
		assert.equal(turn.answered, true);
		assert.deepEqual(turn.messages, [
			{ role: "user", clientId: key, texts: [prompt] },
			{ role: "assistant", phase: "final_answer", text: answer },
		]);
	}
	return result.turns.at(-1).id;
}
async function finished(link, count) {
	await expect
		.poll(
			async () =>
				(await cli("read", link.id)).turns.filter((t) => t.answered).length,
			{ timeout: 20000 },
		)
		.toBe(count);
}
async function rows() {
	await expect(win.locator(".session")).toHaveCount(3);
	const links = [lead, ...workers];
	assert.deepEqual(
		(await cli("list")).conversations,
		links.map(({ id }, i) => ({
			id,
			number: i + 1,
			page: lead.page,
			title: lead.title,
		})),
	);
	for (const index of links.keys()) {
		const number = index + 1;
		const open = win.getByRole("button", {
			name: new RegExp(`^Codex #${number} `),
		});
		await expect(open).toBeEnabled();
		await expect(open).toBeInViewport({ ratio: 1 });
		const row = win.locator(".session").filter({ has: open });
		await row.getByRole("button", { name: "Check" }).click();
		await expect(
			win.getByText(`#${number} · Codex thread found.`),
		).toBeVisible();
	}
}
function send(worker, job) {
	return `printf '%s' '${job.prompt}' | ${command} send ${worker.id} --profile ${profile} --client-id ${job.key}`;
}

// Each yield issues one Codex tool call. Only its returned JSON advances the script.
async function* coordinate() {
	for (const worker of workers) {
		const { id } = worker;
		const result =
			yield `${command} create --profile ${profile} --page ${lead.page} --request-id ${id}`;
		assert.equal(result.id, id);
		assert.equal(result.page, lead.page);
		assert.ok(result.threadId);
		worker.threadId = result.threadId;
	}
	assert.equal(
		new Set([lead, ...workers].flatMap((w) => [w.id, w.threadId])).size,
		6,
	);
	for (const worker of workers)
		queued(yield send(worker, worker.job), worker, worker.job);
	await Promise.all(workers.map((w) => w.job.started.promise));
	for (const worker of workers) {
		const result = yield `${command} status ${worker.id} --profile ${profile}`;
		checkLink(result, worker);
		assert.equal(result.status.type, "active");
	}
	await rows();
	await win.screenshot({ path: "/screens/working.png" });
	for (const worker of workers) worker.job.release.resolve();
	for (const worker of workers) {
		await finished(worker, 1);
		history(
			yield `${command} read ${worker.id} --profile ${profile}`,
			worker,
			worker.job,
		);
	}
	queued(yield send(batcher, follow), batcher, follow);
	return kickoff.answer;
}
function answer(text) {
	return {
		type: "message",
		id: `msg_${crypto.randomUUID()}`,
		role: "assistant",
		phase: "final_answer",
		content: [{ type: "output_text", text }],
	};
}
const script = coordinate();
let call;
let wakes = 0;
async function respond(input, threadId) {
	const last = input.at(-1);
	const prompt = input.findLast((m) => m.role === "user").content.at(-1).text;
	if (threadId !== lead.threadId) {
		const worker = workers.find((w) => w.threadId === threadId);
		assert.ok(worker, threadId);
		const job =
			worker === batcher && prompt === follow.prompt ? follow : worker.job;
		assert.equal(prompt, job.prompt);
		job.started.resolve();
		await job.release.promise;
		return answer(job.answer);
	}
	if (prompt.startsWith("RIGwake ")) {
		history(await cli("read", batcher.id), batcher, draw, follow);
		wakes++;
		return answer(ack);
	}
	assert.equal(prompt, kickoff.prompt);
	let result;
	if (call) {
		assert.equal(last.type, "function_call_output");
		assert.equal(last.call_id, call);
		assert.match(last.output, /Process exited with code 0\n/);
		result = JSON.parse(last.output.split("Output:\n")[1]);
		console.log("Tool result", JSON.stringify(result));
	}
	const { done, value } = await script.next(result);
	if (done) return answer(value);
	call = `call_${crypto.randomUUID()}`;
	return {
		type: "function_call",
		name: "exec_command",
		call_id: call,
		id: `fc_${crypto.randomUUID()}`,
		arguments: JSON.stringify({ cmd: value, yield_time_ms: 10000 }),
	};
}

const start = JSON.parse(
	execFileSync(
		rig,
		[
			"conversation",
			"send",
			lead.id,
			"--profile",
			profile,
			"--client-id",
			kickoff.key,
		],
		{ input: kickoff.prompt, timeout: 10000 },
	),
);
assert.ok(start.threadId);
lead.threadId = start.threadId;
queued(start, lead, kickoff);
await follow.started.promise;
await finished(lead, 1);
async function idle(link) {
	const result = await cli("status", link.id);
	checkLink(result, link);
	assert.equal(result.status.type, "idle");
	assert.deepEqual(result.queue, []);
}
await idle(lead);
assert.equal((await cli("status", batcher.id)).status.type, "active");
assert.equal(wakes, 0);
// Observe outside Codex so the coordinator can finish its turn.
const args = [
	"wake",
	batcher.id,
	"--client-id",
	follow.key,
	"--coordinator",
	lead.id,
	"--profile",
	profile,
	"--timeout",
	"15",
];
const watcher = execute(rig, args, { timeout: 25000 });
follow.release.resolve();
const receipt = JSON.parse((await watcher).stdout);
assert.equal(receipt.delivery, "queued");
const turn = history(await cli("read", batcher.id), batcher, draw, follow);
assert.ok(receipt.queueId);
const key = receipt.clientId;
assert.ok(key);
assert.ok(![kickoff, draw, texture, follow].some((job) => job.key === key));
const claim = {
	worker: batcher.id,
	task: follow.key,
	turn,
	coordinator: lead.id,
	clientId: key,
};
assert.deepEqual(
	JSON.parse(readFileSync(`${profile}/.wake-${batcher.id}-${follow.key}.json`)),
	claim,
);
assert.deepEqual(receipt, {
	...claim,
	delivery: "queued",
	queueId: receipt.queueId,
});
await finished(lead, 2);
await assert.rejects(
	execute(rig, args, { timeout: 5000 }),
	(e) => e.code === 1 && JSON.parse(e.stdout).error === "claimed",
);
for (const link of [lead, ...workers]) await idle(link);
history(await cli("read", lead.id), lead, kickoff, {
	key,
	prompt: `RIGwake worker ${batcher.id} request ${follow.key} completed turn ${turn}`,
	answer: ack,
});
assert.equal(wakes, 1);
await rows();
await win.screenshot({ path: "/screens/completed.png" });
await app.close();
daemon("stop");
model.close();
console.log("PASS", claim);
