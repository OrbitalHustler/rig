import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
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
	copyFileSync("desktop/e2e-failures.mjs", join(desktop, "e2e-failures.mjs"));
	for (const name of ["window", "diagnostics", "incidents", "live-editor"]) {
		writeFileSync(join(desktop, `${name}.test.mjs`), "");
	}
	for (const name of ["pages-launch", "control", "pages-timing"]) {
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
	const env = { ...process.env };
	delete env.NODE_TEST_CONTEXT;
	for (const fail of ["", "pages-launch", "control", "pages-launch,control"]) {
		const result = spawnSync("sh", [resolve("desktop/run-e2e.sh")], {
			cwd,
			encoding: "utf8",
			env: { ...env, FAIL: fail },
		});
		assert.equal(result.status, fail ? 1 : 0, result.stderr + result.stdout);
		assert.equal(
			readFileSync(join(cwd, "order"), "utf8"),
			"pages-launch control pages-timing ",
		);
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
