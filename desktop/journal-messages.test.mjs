import assert from "node:assert/strict";
import test from "node:test";
import { messageGroups } from "./journal-messages.ts";

const messages = [true, false, true, false, false, true, true].map(
	(user, index) => ({
		user,
		turn: String(index < 2 ? 1 : 2),
		item: String(index),
		text: "Message",
		at: null,
	}),
);

test("single replies stand alone and only consecutive replies fold", () => {
	const groups = messageGroups(messages, true, false);
	assert.deepEqual(
		groups.map((group) => group.map((m) => m.item)),
		[["0"], ["1"], ["2"], ["3", "4"], ["5"], ["6"]],
	);
	assert.deepEqual(groups.flat(), messages);
});

test("search exposes each reply and respects Show replies", () => {
	assert.deepEqual(
		messageGroups(messages, true, true),
		messages.map((m) => [m]),
	);
	for (const searching of [true, false]) {
		assert.deepEqual(
			messageGroups(messages, false, searching),
			messages.filter((m) => m.user).map((m) => [m]),
		);
	}
});

test("older history can begin with replies before a user message is available", () => {
	const page = messages.slice(3);
	assert.deepEqual(messageGroups(page, true, false)[0], page.slice(0, 2));
	assert.deepEqual(messageGroups([], true, false), []);
});
