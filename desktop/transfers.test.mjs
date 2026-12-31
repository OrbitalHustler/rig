import assert from "node:assert/strict";
import test from "node:test";
import { withTransfers } from "./conversation/transfers.ts";

const rows = ["parent", "worker"].map((key) => ({
	key,
	name: key,
	bound: true,
}));
const messages = ["first", "follow"].map((id) => ({
	id: `mail:${id}`,
	from: "parent",
	to: "worker",
	origin: "sent",
	kind: "Sent to",
	body: "Check again",
	at: 1,
	received: "wake",
	item: "batch",
}));
const report = {
	id: "stop:5",
	from: "worker",
	to: "parent",
	origin: "reply",
	kind: "Finished",
	body: "Complete",
	at: 2,
	received: "return",
	item: "report",
};
function turn(id, item) {
	return {
		id,
		items: [
			{
				id: item,
				atMs: null,
				kind: "message",
				from: "user",
				cards: { messages: [], reports: [] },
			},
		],
	};
}

test("two identical instructions in one wake have distinct forward and reverse targets", () => {
	const calls = [];
	const open = (...args) => calls.push(args);
	const source = turn("sent", "user");
	const [parent] = withTransfers([source], "parent", messages, rows, open);
	const [worker] = withTransfers(
		[turn("wake", "batch")],
		"worker",
		messages,
		rows,
		open,
		"mail:follow",
	);
	assert.equal(source.items.length, 1);
	const links = worker.items[0].transfers;
	assert.equal(links["mail:first"].picked, false);
	assert.equal(links["mail:follow"].picked, true);
	parent.items.at(-1).transfer.follow("background");
	links["mail:follow"].follow();
	assert.deepEqual(calls, [
		[
			"worker",
			"background",
			{ transfer: { turn: "wake", item: "batch", card: "mail:follow" } },
		],
		[
			"parent",
			undefined,
			{ transfer: { turn: "sent", item: "mail:follow", card: undefined } },
		],
	]);
});

test("a report points to its producing turn and back to the actual delivery", () => {
	const calls = [];
	const show = (key, source) =>
		withTransfers([source], key, [report], rows, (...args) =>
			calls.push(args),
		)[0];
	const parent = show("parent", turn("return", "report"));
	const worker = show("worker", turn("reply", "answer"));
	const result = parent.items[0].transfers["stop:5"];
	assert.equal(result.label, "Worker finished");
	result.follow();
	worker.items.at(-1).transfer.follow();
	assert.deepEqual(calls, [
		[
			"worker",
			undefined,
			{ transfer: { turn: "reply", item: "stop:5", card: undefined } },
		],
		[
			"parent",
			undefined,
			{ transfer: { turn: "return", item: "report", card: "stop:5" } },
		],
	]);
});
