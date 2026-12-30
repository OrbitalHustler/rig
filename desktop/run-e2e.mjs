import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { spec } from "node:test/reporters";

const [suite, ...files] = process.argv.slice(2);
const desktop = suite === "desktop";
if ((!desktop && suite !== "apps") || !files.length) {
	throw Error("Expected desktop or apps and a list of test files");
}

const workers = desktop
	? Number(
			process.env.RIG_DESKTOP_TEST_CONCURRENCY ||
				(availableParallelism() >= 24 ? 8 : 6),
		)
	: Number(process.env.RIG_APP_TEST_CONCURRENCY || 4);
if (!Number.isSafeInteger(workers) || workers < 1) {
	throw Error("Test concurrency must be a positive integer");
}

// New checkouts start with the slowest files from the release profile.
const first = desktop
	? [
			"desktop/pages-chat-send.test.mjs",
			"desktop/pages-spaces.test.mjs",
			"desktop/pages-journal.test.mjs",
			"desktop/pages-launch-recovery.test.mjs",
			"desktop/pages-launch.test.mjs",
			"desktop/pages-editor-drafts.test.mjs",
			"desktop/pages-editor-start.test.mjs",
			"desktop/pages-recovery.test.mjs",
			"desktop/pages-files.test.mjs",
			"desktop/pages-editor-tree.test.mjs",
			"desktop/pages-teams.test.mjs",
			"desktop/pages-workspaces.test.mjs",
			"desktop/pages-windows.test.mjs",
			"desktop/pages-lifecycle.test.mjs",
			"desktop/pages-chat-drafts.test.mjs",
			"desktop/pages-sidebar.test.mjs",
			"desktop/live-editor.test.mjs",
			"desktop/incidents.test.mjs",
			"desktop/control-start.test.mjs",
			"desktop/pages-chat-read.test.mjs",
		]
	: [
			"desktop/apps/recovery.test.mjs",
			"desktop/apps/transition.test.mjs",
			"examples/apps/tests/kanban.test.mjs",
			"desktop/apps/kanban.test.mjs",
		];
const history = `target/${suite}-test-times.json`;
let previous;
try {
	previous = JSON.parse(readFileSync(history, "utf8"));
} catch (error) {
	if (error.code !== "ENOENT")
		console.warn("Ignoring unreadable test timings", error.message);
}
function priority(file) {
	const duration = previous?.[file];
	if (Number.isFinite(duration)) return duration;
	const index = first.indexOf(file);
	return index === -1 ? 0 : first.length - index;
}

const failures = [];
const times = new Map();
async function batch(paths, concurrency) {
	const tests = run({ files: paths, concurrency });
	tests.on(
		"test:complete",
		({ file, entryFile, details, name, line, todo }) => {
			if (entryFile && details.error && !todo)
				console.error(
					relative(process.cwd(), file ?? entryFile),
					line,
					name,
					details.error.message,
				);
			// File completions include startup and teardown. Nested tests have an entryFile.
			if (file && !entryFile)
				times.set(relative(process.cwd(), file), details.duration_ms);
		},
	);
	tests.on("test:fail", ({ name, file, line, todo }) => {
		if (todo) return;
		const location = file ? `${relative(process.cwd(), file)}:${line} ` : "";
		failures.push(`- ${location}${name}`);
	});
	tests.on("test:summary", ({ success, file }) => {
		if (!file && !success) process.exitCode = 1;
	});
	await pipeline(tests, spec(), process.stdout, { end: false });
}

// Never overlap deadline or paint measurements with the parallel batch.
const isolated = desktop
	? ["desktop/control.test.mjs", "desktop/pages-timing.test.mjs"]
	: [];
const parallel = files.filter((file) => !isolated.includes(file));
parallel.sort((a, b) => priority(b) - priority(a));
await batch(parallel, workers);
if (desktop) await batch(isolated, 1);

const ranked = [...times].sort((a, b) => b[1] - a[1]);
console.log(
	"Slowest files (seconds)",
	ranked
		.slice(0, 3)
		.map(([file, ms]) => `${file} ${(ms / 1000).toFixed(1)}`)
		.join(", "),
);
if (failures.length) {
	console.log(desktop ? "Desktop E2E failures:" : "App E2E failures:");
	console.log(failures.join("\n"));
}
if (!process.exitCode) {
	try {
		mkdirSync("target", { recursive: true });
		const temp = `${history}.${process.pid}`;
		writeFileSync(temp, JSON.stringify(Object.fromEntries(ranked), null, 2));
		renameSync(temp, history);
	} catch (error) {
		console.warn("Could not save test timings", error.message);
	}
}
