import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { join } from "node:path";
import test from "node:test";
import diagnostics from "./diagnostics.cjs";

function fixture(t) {
	const profile = fs.mkdtempSync(join(import.meta.dirname, ".diagnostics-"));
	t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
	const folder = join(profile, "logs");
	const desktop = join(folder, "desktop.log");
	const core = join(folder, "core.log");
	let time = 0;
	return {
		profile,
		folder,
		desktop,
		core,
		open: () => diagnostics(profile, undefined, "build-1"),
		records: () =>
			fs.readFileSync(desktop, "utf8").trim().split("\n").map(JSON.parse),
		log(run, event, reason, component = "core") {
			fs.appendFileSync(
				join(folder, `${component}.log`),
				`${JSON.stringify({ component, run, event, reason, time: ++time })}\n`,
			);
		},
	};
}

test("one terminal outcome, clean reopen, private files and fixed folder", async (t) => {
	const a = fixture(t);
	const b = fixture(t);
	const shell = { openPath: t.mock.fn(async () => "") };
	const app = diagnostics(a.profile, shell);
	app.ready();
	app.ready();
	assert.equal(await app.openFolder(b.folder), true);
	assert.deepEqual(shell.openPath.mock.calls[0].arguments, [a.folder]);
	app.stop();
	app.fail("renderer");
	assert.deepEqual(
		a.records().map((r) => r.event),
		["start", "ready", "stop"],
	);
	assert.equal(fs.statSync(a.folder).mode & 0o777, 0o700);
	assert.equal(fs.statSync(a.desktop).mode & 0o777, 0o600);
	assert.deepEqual(a.open().snapshot().incidents, []);
	assert.equal(fs.existsSync(b.folder), false);
});

test("desktop death, renderer loss and later readiness are distinct", (t) => {
	const f = fixture(t);
	f.open().ready();
	const second = f.open();
	second.fail("renderer");
	second.stop();
	const third = f.open();
	assert.deepEqual(
		third
			.snapshot()
			.incidents.map((i) => i.reason)
			.sort(),
		["interrupted", "renderer"],
	);
	assert.ok(third.snapshot().incidents.every((i) => !i.recovered));
	third.ready();
	assert.ok(third.snapshot().incidents.every((i) => i.recovered));
	assert.deepEqual(fixture(t).open().snapshot().incidents, []);
});

test("closed-window retries, late hook, live arrival and exact durable dismissal", (t) => {
	const f = fixture(t);
	f.open().stop();
	f.log("a", "start");
	f.log("b", "start");
	f.log("b", "failed", "startup");
	f.log("c", "start");
	f.log("c", "ready");
	f.log("a", "failed", "process");
	f.log("c", "stop");
	const app = f.open();
	assert.deepEqual(
		app.snapshot().incidents.map((i) => [i.id, i.reason, i.recovered]),
		[
			["core:a", "process", true],
			["core:b", "startup", true],
		],
	);
	f.log("d", "failed", "service");
	assert.equal(app.dismiss("core:a"), true);
	f.log("a", "failed", "process");
	app.stop();
	const next = f.open();
	assert.deepEqual(
		next.snapshot().incidents.map((i) => [i.id, i.recovered]),
		[
			["core:d", false],
			["core:b", true],
		],
	);
	f.log("e", "start");
	f.log("e", "ready");
	assert.ok(next.snapshot().incidents.every((i) => i.recovered));
});

test("torn tail, live completion and unchanged polls", (t) => {
	const f = fixture(t);
	f.open().stop();
	fs.appendFileSync(f.desktop, '{"time":');
	const app = f.open();
	app.fail("load");
	assert.equal(app.snapshot().incidents[0].reason, "load");
	const read = t.mock.method(fs, "readSync");
	app.snapshot();
	assert.equal(read.mock.callCount(), 0);
	fs.appendFileSync(f.core, '{"time":1,"run":"a",');
	app.snapshot();
	fs.appendFileSync(f.core, '"event":"failed","reason":"process"}\n');
	assert.equal(app.snapshot().incidents.length, 2);
});

test("denied storage and failed acknowledgement stay visible until retry", (t) => {
	const f = fixture(t);
	const denied = t.mock.method(fs, "mkdirSync", () => {
		throw new Error("sentinel");
	});
	const app = f.open();
	assert.equal(app.snapshot().warning, true);
	assert.equal(app.retry(), false);
	app.ready();
	denied.mock.restore();
	assert.equal(app.retry(), true);
	assert.deepEqual(
		f.records().map((r) => r.event),
		["start", "ready"],
	);
	f.log("a", "failed", "window", "launcher");
	const [incident] = app.snapshot().incidents;
	const full = t.mock.method(fs, "fsyncSync", () => {
		throw new Error("full");
	});
	assert.equal(app.dismiss(incident.id), false);
	assert.equal(app.snapshot().warning, true);
	assert.deepEqual(app.snapshot().incidents, [incident]);
	full.mock.restore();
	assert.equal(app.dismiss(incident.id), true);
	assert.equal(app.retry(), true);
	assert.deepEqual(app.snapshot(), {
		folder: f.folder,
		warning: false,
		incidents: [],
	});
});

test("never forward free text, paths, exception details or arbitrary dismissals", (t) => {
	const f = fixture(t);
	const app = diagnostics(f.profile, undefined, "/sentinel/release");
	assert.equal(app.dismiss("sentinel"), false);
	app.fail(new Error("sentinel"));
	assert.doesNotMatch(fs.readFileSync(f.desktop, "utf8"), /sentinel/);
	assert.equal(app.snapshot().incidents[0].reason, "process");
});

test("abrupt main process death survives a different HOME and state root", (t) => {
	const f = fixture(t);
	const child = spawnSync(
		process.execPath,
		[
			"-e",
			`
		require("./diagnostics.cjs")(process.argv[1]).ready();
		process.kill(process.pid, "SIGKILL");
	`,
			f.profile,
		],
		{
			cwd: import.meta.dirname,
			env: { HOME: f.profile, XDG_STATE_HOME: join(f.profile, "state") },
		},
	);
	assert.equal(child.signal, "SIGKILL", child.stderr.toString());
	const next = f.open();
	const [incident] = next.snapshot().incidents;
	assert.equal(incident.reason, "interrupted");
	assert.equal(incident.recovered, false);
	next.ready();
	assert.equal(next.snapshot().incidents[0].recovered, true);
});

test("a later serialized launcher start exposes only an unfinished attempt", (t) => {
	const f = fixture(t);
	const app = f.open();
	for (const [run, event] of [
		["a", "start"],
		["b", "start"],
		["b", "ready"],
		["c", "start"],
		["c", "ready"],
		["c", "stop"],
		["d", "start"],
		["d", "ready"],
		["d", "stop"],
	])
		f.log(run, event, undefined, "launcher");
	const rows = app.snapshot().incidents;
	assert.deepEqual(
		rows.map((i) => [i.id, i.recovered]),
		[["launcher:a", true]],
	);
	assert.equal(app.dismiss(rows[0].id), true);
	assert.equal(app.dismiss(rows[0].id), true);
	assert.equal(f.records().filter((r) => r.event === "ack").length, 1);
	app.stop();
	assert.deepEqual(f.open().snapshot().incidents, []);
});

test("directory publication precedes confirming a dismissal", (t) => {
	const f = fixture(t);
	const fsync = fs.fsyncSync;
	const fault = t.mock.method(fs, "fsyncSync", (fd) => {
		if (fs.fstatSync(fd).isDirectory()) throw new Error("full");
		fsync(fd);
	});
	const app = f.open();
	f.log("c", "failed", "process");
	const [item] = app.snapshot().incidents;
	assert.equal(app.dismiss(item.id), false);
	assert.deepEqual(app.snapshot().incidents, [item]);
	fault.mock.restore();
	assert.equal(app.retry(), true);
	assert.equal(app.dismiss(item.id), true);
	app.stop();
	assert.deepEqual(f.open().snapshot().incidents, []);
});

test("lost terminal records report uncertainty and leave a notice at next open", (t) => {
	const f = fixture(t);
	const errors = t.mock.method(console, "error", () => {});
	const app = f.open();
	app.ready();
	const failed = t.mock.method(fs, "writeFileSync", () => {
		throw new Error("private path");
	});
	app.stop();
	failed.mock.restore();
	assert.equal(errors.mock.callCount(), 1);
	assert.doesNotMatch(errors.mock.calls[0].arguments.join(" "), /private path/);
	const next = f.open();
	assert.equal(next.snapshot().incidents[0].reason, "interrupted");
});

test("an unconfirmed dismissal may have committed when its file sync failed", (t) => {
	const f = fixture(t);
	const app = f.open();
	f.log("c", "failed", "process");
	const [item] = app.snapshot().incidents;
	const failed = t.mock.method(fs, "fsyncSync", () => {
		throw new Error("full");
	});
	assert.equal(app.dismiss(item.id), false);
	assert.deepEqual(app.snapshot().incidents, [item]);
	failed.mock.restore();
	app.stop();
	assert.deepEqual(f.open().snapshot().incidents, []);
});
