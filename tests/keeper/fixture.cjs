#!/usr/bin/node
// Mounted as /codex in the real keeper sandbox. No provider or credentials.
const { appendFileSync, readFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const send = (message) => console.log(JSON.stringify(message));
createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method, params } = JSON.parse(line);
	const reply = (result) => send({ id, result });
	if (method === "initialize")
		return reply({
			userAgent: "rig_keeper/0.179.0 simulator",
			codexHome: "/native",
		});
	if (method === "thread/start")
		return reply({
			isolatedDynamicTools: true,
			instructionSources: [],
			modelProvider: "openai",
			approvalPolicy: "never",
			sandbox: { type: "readOnly" },
			thread: {
				id: "keeper",
				ephemeral: true,
				cwd: "/work",
				path: null,
				turns: [],
			},
		});
	if (method !== "turn/start") throw Error("Unexpected RPC");
	const entry = JSON.parse(readFileSync("/native/answer"));
	appendFileSync("/native/calls", `${params.input[0].text}\n`);
	if (entry === "block") return;
	const turn = { id: "review", status: "completed" };
	reply({ turn });
	const threadId = params.threadId;
	send({
		method: "item/completed",
		params: {
			threadId,
			turnId: turn.id,
			item: {
				type: "agentMessage",
				phase: "final_answer",
				text: JSON.stringify({ entry }),
			},
		},
	});
	send({ method: "turn/completed", params: { threadId, turn } });
});
