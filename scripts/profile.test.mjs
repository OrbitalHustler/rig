import assert from "node:assert/strict";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import profile from "../desktop/profile.cjs";

test("desktop defaults stay outside the checkout", (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-home-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const repo = join(home, "repo");
	mkdirSync(join(repo, ".rig/reviews"), { recursive: true });
	const choose = (env) => profile({ HOME: home, ...env }, repo);
	for (const value of [undefined, "", "relative"])
		assert.equal(
			choose({ XDG_DATA_HOME: value }),
			join(home, ".local/share/rig"),
		);
	const data = join(home, "data");
	assert.equal(choose({ XDG_DATA_HOME: data }), join(data, "rig"));
	assert.throws(() => choose({ HOME: undefined }), /HOME/);
	for (const value of ["", "relative"])
		assert.throws(() => choose({ RIG_PROFILE_DIR: value }), /absolute/);
	assert.throws(() => choose({ XDG_DATA_HOME: repo }), /outside/);
	symlinkSync(repo, data);
	assert.throws(() => choose({ XDG_DATA_HOME: join(data, "sub") }), /outside/);
	// The kernel follows the link before stepping back. path.join would not.
	mkdirSync(join(home, "nested/sub"), { recursive: true });
	symlinkSync(join(home, "nested/sub"), join(home, "alias"));
	mkdirSync(join(home, "nested/p"));
	mkdirSync(join(home, "p"));
	const ambiguous = `${home}/alias/../p`;
	assert.equal(realpathSync.native(ambiguous), join(home, "nested/p"));
	assert.equal(choose({ RIG_PROFILE_DIR: data }), data);
	for (const name of ["RIG_PROFILE_DIR", "XDG_DATA_HOME", "HOME"])
		assert.throws(
			() => choose({ [name]: ambiguous }),
			/without \.\. components/,
		);
	const legacy = join(repo, ".rig/desktop");
	symlinkSync(join(home, "missing"), legacy);
	assert.throws(() => choose({}), /legacy/);
	assert.throws(() => choose({ RIG_PROFILE_DIR: legacy }), /ENOENT/);
});

test("the checkout recognizes a moved default but refuses a substituted copy", (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-moved-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const checkout = join(home, "repo"),
		legacy = join(checkout, ".rig/desktop");
	const moved = join(home, ".local/share/rig");
	mkdirSync(join(checkout, ".rig"), { recursive: true });
	mkdirSync(moved, { recursive: true });
	const choose = () => profile({ HOME: home }, checkout);
	symlinkSync(moved, legacy);
	writeFileSync(join(moved, "pages.sqlite"), "fixture");
	assert.throws(choose, /legacy/);
	writeFileSync(
		join(moved, ".rig-profile.json"),
		JSON.stringify({
			version: 1,
			id: crypto.randomUUID(),
			inode: String(statSync(moved, { bigint: true }).ino),
			aliases: [legacy],
		}),
		{ mode: 0o600 },
	);
	assert.equal(choose(), moved);
	const installed = () =>
		profile({ RIG_PROFILE_DIR: moved }, join(home, "release"));
	const standalone = () => profile({ HOME: home }, join(home, "release"));
	assert.equal(installed(), moved);
	const parked = join(home, "original");
	renameSync(moved, parked);
	cpSync(parked, moved, { recursive: true });
	assert.throws(choose, /legacy/);
	assert.throws(installed, /moved profile/);
	assert.throws(standalone, /moved profile/);
	renameSync(moved, join(home, "copy"));
	renameSync(parked, moved);
	assert.equal(installed(), moved);
	assert.equal(standalone(), moved);
});
