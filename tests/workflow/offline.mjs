import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { _electron, expect } from "@playwright/test";

assert.equal(process.cwd(), "/app");
assert.equal(process.env.HOME, "/fixture");
const profile = "/fixture/profile";
assert.equal(process.env.RIG_PROFILE_DIR, profile);
const root = "/fixture/.codex";

const rig = "/app/Rig tools/debug/rig";
let external;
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
	`developer_instructions = "Keep this fixture directive."
approval_policy = "never"
sandbox_mode = "danger-full-access"
model_provider = "fixture"
model = "gpt-5"
check_for_update_on_startup = false
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${model.address().port}/v1"
wire_api = "responses"
[projects."/fixture/profile/conversations"]
trust_level = "trusted"
`,
);
function daemon(cmd) {
	return JSON.parse(
		execFileSync("codex", ["app-server", "daemon", cmd], {
			timeout: 12000,
			env: { ...process.env, RIG_PROFILE_DIR: undefined },
		}),
	);
}
daemon("start");
console.log("Codex", daemon("version").appServerVersion);
const execute = promisify(execFile);
const coreBinary = "/app/target/debug/rig-core";
mkdirSync(profile);
async function startOwner() {
	const owner = spawn(coreBinary, ["serve", "--profile", profile]);
	await expect
		.poll(async () => {
			const status = await execute(rig, [
				"core",
				"status",
				"--profile",
				profile,
			]).catch(() => null);
			return status && JSON.parse(status.stdout).pid;
		})
		.toBe(owner.pid);
	return owner;
}
async function stopOwner() {
	const stopped = once(owner, "exit");
	owner.kill();
	assert.deepEqual(await stopped, [0, null]);
}
let owner = await startOwner();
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
await button("New node").click();
const title = win.getByRole("textbox", { name: "Node title" });
await title.fill("Frame budget");
await expect(win.locator("footer output")).toHaveText("Saved");
execFileSync("target/debug/rig", [
	"conversation",
	"create",
	"--profile",
	profile,
	"--node",
	"1",
	"--request-id",
	crypto.randomUUID(),
]);
await expect(win.locator(".session-open")).toBeVisible();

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
	{ id: lead.id, number: 1, nodes: [1], page: 1, title: "Frame budget" },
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
const workers = [
	{ name: "Draw calls", job: draw, id: crypto.randomUUID() },
	{ name: "Texture memory", job: texture, id: crypto.randomUUID() },
];
const [batcher] = workers;
const kickoff = task(
	"Investigate frame cost with two workers",
	"Both results received. Waiting for batching.",
);
const ack = "Batching reduced draw calls from 420 to 105.";
function checkLink(result, link) {
	assert.equal(result.id, link.id);
	assert.equal(result.threadId, link.threadId);
}
function accepted(result, link, job) {
	assert.equal(result.requestId, job.key);
	assert.equal(result.recipient, workers.indexOf(link) + 2);
	assert.equal(result.accepted, true);
	assert.equal(result.delivery, "waiting");
}
function delivered({ sent }, ...jobs) {
	for (const job of jobs) {
		const receipt = sent.find((m) => m.requestId === job.key);
		assert.equal(receipt.delivery, "read");
		assert.ok(receipt.clientId);
		assert.ok(receipt.turn);
		job.receipt = receipt;
	}
}
function history(result, link, ...jobs) {
	checkLink(result, link);
	assert.equal(result.turns.length, jobs.length);
	for (const [
		i,
		{ prompt, answer, key, submitted, receipt },
	] of jobs.entries()) {
		const turn = result.turns[i];
		assert.ok(turn.id);
		assert.equal(turn.status, "completed");
		assert.equal(turn.answered, true);
		if (receipt) assert.equal(turn.id, receipt.turn);
		assert.deepEqual(turn.messages, [
			{
				role: "user",
				clientId: receipt?.clientId ?? key,
				texts: [submitted ?? prompt],
			},
			{ role: "assistant", phase: "final_answer", text: answer },
		]);
	}
	return result.turns.at(-1).id;
}
async function finished(link, count) {
	await expect
		.poll(
			async () => {
				// A history page is invalidated if a running turn finishes mid-read.
				const { status, queue } = await cli("status", link.id);
				if (status.type === "active" || queue.length) return 0;
				return (await cli("read", link.id)).turns.filter((t) => t.answered)
					.length;
			},
			{ timeout: 20000 },
		)
		.toBe(count);
}
function checkList({ conversations }) {
	assert.deepEqual(
		conversations,
		[lead, ...workers].map(({ id, name }, i) => ({
			id,
			number: i + 1,
			nodes: [lead.page],
			page: lead.page,
			title: lead.title,
			...(name ? { name } : {}),
		})),
	);
}

async function rows(states, screenshot) {
	const sessions = win.locator(".session");
	await expect(sessions).toHaveCount(3);
	checkList(await cli("list"));
	for (const [index, link] of [lead, ...workers].entries()) {
		const number = index + 1;
		const row = win.getByRole("group", {
			name: `Codex #${number}`,
			exact: true,
		});
		const options = row.getByRole("button", { name: "Conversation actions" });
		await expect(options).toBeEnabled();
		await expect(options).toBeInViewport({ ratio: 1 });
		if (link.name) {
			const name = row.getByText(link.name, { exact: true });
			await expect(name).toBeVisible();
			await expect(name).toBeInViewport({ ratio: 1 });
		}
		const state = row.getByText(states[index], { exact: true });
		await expect(state).toBeVisible({ timeout: 10000 });
		await expect(state).toBeInViewport({ ratio: 1 });
		await options.click();
		const actions = win.getByRole("dialog");
		await expect(
			actions.getByRole("button", { name: "Open in Herdr ↗" }),
		).toBeEnabled();
		await actions.getByRole("button", { name: "Check", exact: true }).click();
		await expect(
			win.getByText(`#${number} · Codex thread found.`),
		).toBeVisible();
	}
	// Here now sorts by urgency. Check all three again by identity.
	for (const [i, state] of states.entries()) {
		await expect(
			win
				.getByRole("group", { name: `Codex #${i + 1}`, exact: true })
				.locator(".activity"),
		).toHaveText(state);
	}
	await win.screenshot({ path: `/screens/${screenshot}.png` });
}
function identify(
	thread,
	session = thread,
	cwd = `${profile}/conversations/${batcher.id}`,
) {
	return execute(rig, ["whoami"], {
		cwd,
		timeout: 10000,
		env: {
			...process.env,
			CODEX_THREAD_ID: thread,
			CODEX_SESSION_ID: session,
		},
	});
}
async function rejectsIdentity(...args) {
	await assert.rejects(identify(...args), (e) => {
		assert.equal(e.code, 1);
		const result = JSON.parse(e.stdout);
		assert.deepEqual(Object.keys(result), ["error", "outcome"]);
		assert.equal(result.outcome, "notDispatched");
		assert.ok(result.error);
		assert.notEqual(result.error, "Rig Core process is not visible");
		assert.notEqual(
			result.error,
			"Permission denied connecting to the Codex daemon socket",
		);
		return true;
	});
}

// Check refusals while both workers are active on one page in separate directories.
async function challengeIdentity() {
	const thread = batcher.threadId;
	await rejectsIdentity();
	await rejectsIdentity(thread, workers[1].threadId);
	await rejectsIdentity(crypto.randomUUID());
	await rejectsIdentity(thread, thread, "/fixture");
	const db = new DatabaseSync(`${profile}/pages.sqlite`);
	db.prepare("UPDATE pages SET deleted=1 WHERE id=?").run(lead.page);
	const caller = JSON.parse((await identify(thread)).stdout);
	assert.equal(caller.id, batcher.id);
	assert.deepEqual(caller.nodes, []);
	assert.ok(!("page" in caller));
	db.prepare("UPDATE pages SET deleted=NULL WHERE id=?").run(lead.page);
	db.close();
}

function send(command, profile, worker, job) {
	return `printf '%s' '${job.prompt}' | ${command} send ${worker.id} --profile ${profile} --why 'Measure frame cost' --request-id ${job.key}`;
}

// Strings request shell commands. The first answer suspends this script until the wake.
async function* coordinate() {
	const { executable, profile, page } = lead.identity;
	const command = `"${executable}" conversation`;
	for (const worker of workers) {
		const { id } = worker;
		const result =
			yield `${command} create --profile ${profile} --page ${page} --request-id ${id} --name '${worker.name}'`;
		assert.equal(result.id, id);
		assert.equal(result.page, lead.page);
		assert.ok(result.threadId);
		worker.threadId = result.threadId;
	}
	assert.equal(
		new Set([lead, ...workers].flatMap((w) => [w.id, w.threadId])).size,
		6,
	);
	checkList(yield `${command} list --profile ${profile}`);
	for (const worker of workers)
		accepted(
			yield send(command, profile, worker, worker.job),
			worker,
			worker.job,
		);
	await Promise.all(workers.map((w) => w.job.started.promise));
	// Same release, but with its CLI missing. No conversation may be reserved.
	function core(request) {
		return JSON.parse(
			execFileSync(
				"/app/broken/rig-core",
				["bridge", `${profile}/pages.sqlite`],
				{
					input: JSON.stringify({
						id: 1,
						op: "conversation",
						page: lead.page,
						request,
					}),
					timeout: 10000,
				},
			),
		).value;
	}
	const { preview } = core({ action: "preview", provider: "codex" });
	const refused = core({ action: "start", preview });
	assert.match(refused.message, /Check the Rig executable/);
	assert.equal(refused.rows.length, initial.length + workers.length);
	await stopOwner();

	for (const worker of workers) {
		const result = yield `${command} status ${worker.id} --profile ${profile}`;
		checkLink(result, worker);
		assert.equal(result.status.type, "active");
	}
	await challengeIdentity();
	owner = await startOwner();
	await rows(["Working", "Working", "Working"], "working");
	for (const worker of workers) worker.job.release.resolve();
	for (const worker of workers) await finished(worker, 1);
	delivered(yield `${command} read --profile ${profile}`, draw, texture);
	for (const worker of workers) {
		history(
			yield `${command} read ${worker.id} --profile ${profile} --request-id ${crypto.randomUUID()}`,
			worker,
			worker.job,
		);
	}
	accepted(yield send(command, profile, batcher, follow), batcher, follow);
	const wait = yield `${command} wait ${batcher.id} --in 30s`;
	assert.equal(wait.waiting, true);
	const notice = yield answer(kickoff.answer);
	delivered(yield `${command} read --profile ${profile}`, follow);
	const completed = history(
		await cli("read", batcher.id),
		batcher,
		draw,
		follow,
	);
	assert.ok(notice.includes(completed));
	assert.ok(notice.includes(follow.answer));
	assert.ok(notice.includes(wait.requestId));
	const evidence = yield `${command} read ${batcher.id} --profile ${profile}`;
	assert.equal(history(evidence, batcher, draw, follow), completed);
	for (const worker of workers) {
		checkIdle(
			yield `${command} status ${worker.id} --profile ${profile}`,
			worker,
		);
	}
	return answer(ack);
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

let wakes = 0;

function tool(name, args, owner = lead) {
	owner.call = {
		id: `call_${crypto.randomUUID()}`,
	};
	return {
		type: "function_call",
		name,
		call_id: owner.call.id,
		id: `fc_${crypto.randomUUID()}`,
		arguments: JSON.stringify(args),
	};
}
async function respond(input, threadId) {
	if (external) return external(input, threadId);
	// Codex can append a developer message after a running tool result.
	let last = input.findLast(
		(m) => m.type === "function_call_output" || m.role === "user",
	);
	const prompt = input.findLast((m) => m.role === "user").content.at(-1).text;
	const worker = [lead, ...workers].find((w) => w.threadId === threadId);
	assert.ok(worker, threadId);
	if (!worker.identity) {
		if (!worker.call) {
			const instructions = input
				.filter((m) => m.role === "developer")
				.flatMap((m) => m.content)
				.map((c) => c.text)
				.join("\n");
			assert.match(instructions, /Keep this fixture directive/);
			for (const op of [
				"conversation create",
				"conversation add",
				"conversation list",
				"conversation status",
				"conversation read",
				"conversation send",
				"conversation wait",
			])
				assert.ok(instructions.includes(op), op);
			const cmd = instructions.match(/^.+ whoami$/m)?.[0];
			assert.ok(cmd);
			assert.ok(!instructions.includes(worker.id));
			if (worker === batcher) {
				assert.ok(instructions.includes('"Rig Core process is not visible"'));
				assert.match(instructions, /one-time approval/);
				worker.probe = cmd;
				return tool(
					"exec_command",
					{
						cmd: `bwrap --unshare-pid --ro-bind / / --dev /dev --proc /proc --chdir "$PWD" -- ${cmd}`,
						yield_time_ms: 10000,
					},
					worker,
				);
			}
			return tool("exec_command", { cmd, yield_time_ms: 10000 }, worker);
		}
		assert.equal(last.call_id, worker.call.id);
		if (worker.probe) {
			assert.match(last.output, /Process exited with code 1\n/);
			assert.deepEqual(JSON.parse(last.output.split("Output:\n")[1]), {
				error: "Rig Core process is not visible",
				outcome: "notDispatched",
			});
			const cmd = worker.probe;
			delete worker.probe;
			return tool("exec_command", { cmd, yield_time_ms: 10000 }, worker);
		}
		assert.match(last.output, /Process exited with code 0\n/);
		worker.identity = JSON.parse(last.output.split("Output:\n")[1]);
		assert.match(worker.identity.hint, /rig conversation wait/);
		assert.deepEqual(worker.identity, {
			hint: worker.identity.hint,
			id: worker.id,
			nodes: [lead.page],
			page: lead.page,
			profile,
			executable: rig,
		});
		console.log("Verified whoami", worker.id);
		worker.call = undefined;
		last = input.findLast((m) => m.role === "user");
	}
	const call = lead.call;
	if (worker !== lead) {
		const job =
			worker === batcher && prompt.split("\n")[1] === follow.prompt
				? follow
				: worker.job;
		const [sender, words, instruction] = prompt.split("\n");
		assert.match(
			sender,
			/^From rig:conversation\/1 · .+ · .+Z · Measure frame cost$/,
		);
		assert.equal(words, job.prompt);
		assert.match(instruction, /^Rig · 1 item/);
		job.submitted = prompt;
		job.started.resolve();
		await job.release.promise;
		return answer(job.answer);
	}
	let result;
	if (!call) {
		assert.equal(last.role, "user");
		if (prompt.startsWith("Rig wake · ")) wakes++;
		else {
			assert.match(prompt, /^From Terminal · /);
			assert.equal(prompt.split("\n")[1], kickoff.prompt);
			kickoff.submitted = prompt;
		}
		result = prompt;
	} else {
		assert.equal(last.type, "function_call_output");
		assert.equal(last.call_id, call.id);
		assert.match(last.output, /Process exited with code 0\n/);
		result = JSON.parse(last.output.split("Output:\n")[1]);
		console.log("Tool result", JSON.stringify(result));
	}
	lead.call = undefined;
	const { value } = await script.next(result);
	if (typeof value !== "string") return value;
	return tool("exec_command", {
		cmd: value,
		yield_time_ms: 10000,
	});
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
checkLink(start, lead);
assert.equal(start.delivery, "waiting");
assert.equal(start.clientId, kickoff.key);
await follow.started.promise;
await finished(lead, 1);
function checkIdle(result, link) {
	checkLink(result, link);
	assert.equal(result.status.type, "idle");
	assert.deepEqual(result.queue, []);
}
checkIdle(await cli("status", lead.id), lead);
assert.equal((await cli("status", batcher.id)).status.type, "active");
assert.equal(wakes, 0);
await rows(["Asleep", "Working", "Finished"], "follow-up");
follow.release.resolve();
await finished(lead, 2);
const turn = history(await cli("read", batcher.id), batcher, draw, follow);
const user = (await cli("read", lead.id)).turns[1].messages[0];
const key = user.clientId;
assert.ok(key);
assert.ok(![kickoff, draw, texture, follow].some((job) => job.key === key));
assert.ok(user.texts[0].includes(turn));
for (const link of [lead, ...workers])
	checkIdle(await cli("status", link.id), link);
const leadHistory = await cli("read", lead.id);
assert.deepEqual(leadHistory.terminalMessages, [
	{ clientId: kickoff.key, delivery: "read" },
]);
kickoff.receipt = {
	clientId: leadHistory.turns[0].messages[0].clientId,
	turn: leadHistory.turns[0].id,
};
history(leadHistory, lead, kickoff, {
	key,
	prompt: user.texts[0],
	answer: ack,
});
assert.equal(wakes, 1);
await rejectsIdentity(batcher.threadId);
await rows(["Finished", "Finished", "Finished"], "completed");
const { testLink } = await import("./link.mjs");
await testLink({
	execute,
	app,
	win,
	rig,
	profile,
	root,
	cli,
	answer,
	tool,
	finished,
	setModel: (handler) => {
		external = handler;
	},
});
const { recovery } = await import("./recovery.mjs");
await recovery({
	win,
	root,
	daemon,
	cli,
	button,
	setModel: (handler) => {
		external = (input, id) => {
			const prompt = input.findLast((item) => item.role === "user")
				?.content?.[0]?.text;
			return answer(
				["Standalone fixture", "ContinueFixture"].includes(prompt)
					? handler(id)
					: "Title",
			);
		};
	},
});
await app.close();
await stopOwner();
assert.equal(daemon("version").status, "running");
assert.equal(daemon("stop").status, "stopped");
model.close();
console.log("PASS", wakes, "wake for", turn);
