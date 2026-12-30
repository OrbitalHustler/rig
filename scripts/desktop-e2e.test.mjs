import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("desktop E2E reports both batches and fails if either fails", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "rig-e2e-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const desktop = join(cwd, "desktop");
	mkdirSync(desktop);
	for (const name of ["window", "diagnostics", "incidents", "live-editor"]) {
		writeFileSync(join(desktop, `${name}.test.mjs`), "");
	}
	for (const name of [
		"pages-launch",
		"control-start",
		"control",
		"pages-timing",
	]) {
		writeFileSync(
			join(desktop, `${name}.test.mjs`),
			`
			import { appendFileSync } from "node:fs";
			import test from "node:test";
			test("${name}", () => {
				appendFileSync("order", "${name} ");
				if (process.env.FAIL.split(",").includes("${name}")) throw Error("fixture");
			});
		`,
		);
	}
	const env = { ...process.env, XDG_RUNTIME_DIR: cwd };
	delete env.NODE_TEST_CONTEXT;
	for (const fail of [
		"",
		"pages-launch",
		"control-start",
		"control",
		"pages-launch,control",
	]) {
		const result = spawnSync("sh", [resolve("desktop/run-e2e.sh")], {
			cwd,
			encoding: "utf8",
			env: { ...env, FAIL: fail },
		});
		assert.equal(result.status, fail ? 1 : 0, result.stderr + result.stdout);
		if (fail) assert.match(result.stderr, /fixture/);
		const order = readFileSync(join(cwd, "order"), "utf8").trim().split(" ");
		assert.deepEqual(order.slice(0, 2).sort(), [
			"control-start",
			"pages-launch",
		]);
		assert.deepEqual(order.slice(2), ["control", "pages-timing"]);
		writeFileSync(join(cwd, "order"), "");
		const summary = result.stdout.split("Desktop E2E failures:\n")[1];
		if (!fail) assert.equal(summary, undefined);
		else
			assert.deepEqual(
				summary
					?.trim()
					.split("\n")
					.map((line) => line.split(" ").at(-1)),
				fail.split(","),
			);
	}
});

test("app scheduling uses timings only for order and preserves the last successful run", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "rig-app-e2e-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	mkdirSync(join(cwd, "desktop/apps"), { recursive: true });
	const files = [
		"desktop/apps/other.test.mjs",
		"desktop/apps/recovery.test.mjs",
	];
	for (const file of files) {
		writeFileSync(
			join(cwd, file),
			`
			import { appendFileSync } from "node:fs";
			import test from "node:test";
			test("${file}", () => {
				appendFileSync("order", "${file}\\n");
				if (process.env.BROKEN === "${file}") throw Error("fixture");
			});
		`,
		);
	}
	const history = join(cwd, "target/apps-test-times.json");
	const order = join(cwd, "order");
	function run(broken = "") {
		writeFileSync(order, "");
		const env = {
			...process.env,
			RIG_APP_TEST_CONCURRENCY: "1",
			BROKEN: broken,
		};
		delete env.NODE_TEST_CONTEXT;
		const result = spawnSync(
			process.execPath,
			[resolve("desktop/run-e2e.mjs"), "apps", ...files],
			{ cwd, encoding: "utf8", env },
		);
		assert.equal(result.status, broken ? 1 : 0, result.stdout + result.stderr);
		return readFileSync(order, "utf8").trim().split("\n");
	}
	assert.deepEqual(run(), files.toReversed());
	const recorded = JSON.parse(readFileSync(history, "utf8"));
	assert.deepEqual(Object.keys(recorded).sort(), files);
	for (const ms of Object.values(recorded)) assert.ok(ms > 0);
	const prior = JSON.stringify({ [files[0]]: 100, "deleted.test.mjs": 500 });
	writeFileSync(history, prior);
	assert.deepEqual(run(files[0]), files);
	assert.equal(readFileSync(history, "utf8"), prior);
	writeFileSync(history, "broken");
	assert.deepEqual(run(), files.toReversed());
});

test("desktop preflight identifies a missing Chromium executable", () => {
	const result = spawnSync(process.execPath, ["desktop/renderer-browser.mjs"], {
		encoding: "utf8",
		env: { ...process.env, RIG_CHROMIUM: resolve("missing-chromium") },
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /missing-chromium/);
	assert.match(result.stderr, /RIG_CHROMIUM/);
});

test("focused desktop runs require a matching case and propagate failures", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "rig-focus-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	mkdirSync(join(cwd, "desktop"));
	const file = "desktop/example.test.mjs";
	writeFileSync(
		join(cwd, file),
		`
		import test from "node:test";
		test("good case", () => {});
		test("bad case", () => { throw Error("fixture"); });
	`,
	);
	const env = { ...process.env, XDG_RUNTIME_DIR: cwd };
	delete env.NODE_TEST_CONTEXT;
	function focus(...args) {
		return spawnSync("sh", [resolve("desktop/run-e2e.sh"), "focus", ...args], {
			cwd,
			encoding: "utf8",
			env,
		});
	}
	assert.equal(focus(file, "good case").status, 0);
	assert.equal(focus(file).status, 1);
	const missing = focus(file, "absent");
	assert.equal(missing.status, 1);
	assert.match(missing.stderr, /No matching tests ran/);
	assert.equal(focus().status, 1);
});
