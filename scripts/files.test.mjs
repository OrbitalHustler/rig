import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

for (const [file, good, bad] of [
	["x.ts", "export const x = 1;\n", "export const x=1;\n"],
	["x.ts", "export const x = 1;\n", "debugger;\n"],
	["x.rs", "fn main() {}\n", "fn main(){}\n"],
	["x.rs", "fn main() {}\n", "fn main() {\n    dbg!(1);\n}\n"],
	["x.md", "hello\n", "hello \n"],
]) {
	test(`staged checks ${bad.trimEnd()}`, (t) => {
		const cwd = mkdtempSync(join(tmpdir(), "rig-index-"));
		t.after(() => rmSync(cwd, { recursive: true, force: true }));
		const env = Object.fromEntries(
			Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
		);
		const git = (...args) =>
			execFileSync("git", args, { cwd, env, encoding: "utf8" });
		git("init", "-q");
		copyFileSync("rust-toolchain.toml", join(cwd, "rust-toolchain.toml"));
		for (const [index, work, ok] of [
			[bad, good, false],
			[good, bad, true],
		]) {
			writeFileSync(join(cwd, file), index);
			git("add", file);
			writeFileSync(join(cwd, file), work);
			const result = spawnSync(
				process.execPath,
				[resolve("scripts/files.mjs"), "staged"],
				{ cwd, env },
			);
			assert.equal(result.status === 0, ok, result.stderr.toString());
			assert.equal(git("show", `:${file}`), index);
			assert.equal(readFileSync(join(cwd, file), "utf8"), work);
		}
	});
}
