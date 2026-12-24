import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { runnerImport } from "vite";

test("row actions accept each keyboard press but only the first click of a series", async () => {
	const {
		module: { RowAction },
	} = await runnerImport("./desktop/RowAction.tsx");
	const accepted = [];
	// A different row can move under the pointer after each press.
	for (const detail of [1, 2, 3, 0, 0, 1]) {
		const button = RowAction({
			onClick: (event) => accepted.push(event.detail),
		});
		assert.equal(button.props.type, "button");
		button.props.onClick({ detail });
	}
	assert.deepEqual(accepted, [1, 0, 0, 1]);
});

test("the dashboard and conversation panels use RowAction for disappearing rows", () => {
	const unguarded = [];
	for (const dir of ["dashboard", "writing", "questions", "frame"]) {
		const root = new URL(`../desktop/${dir}/`, import.meta.url);
		for (const name of readdirSync(root).filter(
			(n) => n.endsWith(".tsx") && n !== "preview.tsx",
		)) {
			const source = readFileSync(new URL(name, root), "utf8");
			for (const [tag] of source.matchAll(/<button\b.*?<\/button>/gs)) {
				const action = tag.match(
					/\b(?:Done|Undo|Keep pilot|Change pilot|Dismiss|Remove|Allow|Deny|Send now|Continue goal|Take out)\b|\{action\}/,
				);
				if (action) unguarded.push(`${dir}/${name} ${action[0]}`);
			}
		}
	}
	assert.deepEqual(unguarded, []);
});
