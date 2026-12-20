import assert from "node:assert/strict";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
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
	assert.throws(() => choose({ XDG_DATA_HOME: join(data, "sub") }), /physical/);
	// The kernel follows the link before stepping back. path.join would not.
	mkdirSync(join(home, "nested/sub"), { recursive: true });
	symlinkSync(join(home, "nested/sub"), join(home, "alias"));
	mkdirSync(join(home, "nested/p"));
	mkdirSync(join(home, "p"));
	const ambiguous = `${home}/alias/../p`;
	assert.equal(realpathSync.native(ambiguous), join(home, "nested/p"));
	assert.throws(() => choose({ RIG_PROFILE_DIR: data }), /physical/);
	for (const name of ["RIG_PROFILE_DIR", "XDG_DATA_HOME", "HOME"])
		assert.throws(
			() => choose({ [name]: ambiguous }),
			/without \.\. components/,
		);
	const legacy = join(repo, ".rig/desktop");
	symlinkSync(join(home, "missing"), legacy);
	assert.equal(choose({}), join(home, ".local/share/rig"));
	assert.throws(() => choose({ RIG_PROFILE_DIR: legacy }), /ENOENT/);
});

test("marked defaults and overrides require the original directory", (t) => {
	const home = mkdtempSync(join(tmpdir(), "rig-profile-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const checkout = join(home, "repo");
	const root = join(home, ".local/share/rig");
	mkdirSync(root, { recursive: true });
	const choose = () => profile({ HOME: home }, checkout);
	const installed = () =>
		profile({ RIG_PROFILE_DIR: root }, join(home, "release"));
	const marker = join(root, ".rig-profile.json");
	const data = {
		version: 1,
		id: crypto.randomUUID(),
		inode: String(statSync(root, { bigint: true }).ino),
	};
	const valid = JSON.stringify(data);
	writeFileSync(marker, valid, { mode: 0o600 });
	assert.throws(choose, /Cannot verify profile/);
	writeFileSync(join(root, "pages.sqlite"), "fixture");
	assert.equal(choose(), root);
	assert.equal(installed(), root);
	for (const invalid of [
		"{",
		JSON.stringify({ ...data, aliases: [home] }),
		JSON.stringify({ ...data, version: 2 }),
		JSON.stringify({ ...data, id: "00000000-0000-0000-0000-000000000000" }),
		JSON.stringify({ ...data, inode: Number(data.inode) }),
	]) {
		writeFileSync(marker, invalid);
		assert.throws(choose, /Cannot verify profile/);
		assert.equal(readFileSync(marker, "utf8"), invalid);
	}
	writeFileSync(marker, valid);
	chmodSync(marker, 0o644);
	assert.throws(choose, /Cannot verify profile/);
	chmodSync(marker, 0o600);
	const parked = join(home, "original");
	renameSync(root, parked);
	cpSync(parked, root, { recursive: true });
	assert.throws(choose, /Cannot verify profile/);
	assert.throws(installed, /Cannot verify profile/);
	renameSync(root, join(home, "copy"));
	renameSync(parked, root);
	assert.equal(installed(), root);
	assert.equal(choose(), root);
});
