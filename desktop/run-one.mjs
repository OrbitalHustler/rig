import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { spec } from "node:test/reporters";

const [file, pattern, ...extra] = process.argv.slice(2);
if (!/^desktop\/[^/]+\.test\.mjs$/.test(file) || extra.length)
	throw Error("Expected a desktop test file and optional test name pattern");

const tests = run({
	files: [file],
	testNamePatterns: pattern ? [new RegExp(pattern)] : undefined,
});
// Node reports the file itself as passing when no test name matches.
let matched = false;
tests.on("test:complete", ({ entryFile, skip, todo }) => {
	if (entryFile && !skip && !todo) matched = true;
});
tests.on("test:summary", ({ file, success }) => {
	if (file) return;
	if (!success) process.exitCode = 1;
	else if (!matched) {
		console.error("No matching tests ran");
		process.exitCode = 1;
	}
});
await pipeline(tests, spec(), process.stdout);
