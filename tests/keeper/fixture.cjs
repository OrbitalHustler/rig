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
			model: params.model,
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
	let answer;
	if (params.outputSchema.properties.entry) {
		const entry = JSON.parse(readFileSync("/native/answer"));
		appendFileSync("/native/calls", `${params.input[0].text}\n`);
		if (entry === "block") return;
		answer = { entry };
	} else {
		// Private reader sandboxes only see this read-only fixture file.
		const step = JSON.parse(readFileSync("/native/auth.json"));
		const input = JSON.parse(params.input[0].text);
		if (step === "review" || step === "refresh") {
			if (!params.outputSchema.properties.summary)
				throw Error("Expected node summary");
			if (
				step === "refresh" &&
				(!input.locked ||
					input.summary !== "Take the eastern crossing in winter.")
			)
				throw Error("Wrong summary evidence");
			answer = {
				summary: "Take the eastern crossing in winter.",
				title: "Winter crossings",
			};
		} else {
			if (step === "node" && input.hint !== "Include winter")
				throw Error("Wrong hint");
			if (step === "chat" && input.evidence.title !== "Test the ferry")
				throw Error("Wrong chat");
			answer = {
				titles: [
					"Winter route",
					"Ferry plan",
					"Winter route",
					"East crossing",
					"Extra",
				],
			};
		}
	}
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
				text: JSON.stringify(answer),
			},
		},
	});
	send({ method: "turn/completed", params: { threadId, turn } });
});
