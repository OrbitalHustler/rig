import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createRuntime } from "./runtime.cjs";

function fixture(t) {
	const dir = fs.mkdtempSync("/tmp/rig-runtime-");
	const root = join(dir, "catalog".repeat(20));
	const running = [];
	t.after(async () => {
		try {
			await Promise.all(running.map((r) => r.close()));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
	function source(version, config = {}) {
		const path = join(dir, version);
		fs.mkdirSync(join(path, "frontend"), { recursive: true });
		fs.writeFileSync(join(path, "frontend/index.html"), version);
		fs.copyFileSync(
			join(import.meta.dirname, "runtime-fixture.py"),
			join(path, "backend.py"),
		);
		fs.writeFileSync(
			join(path, "rig.json"),
			JSON.stringify({
				id: "sample",
				version,
				format: 1,
				command: ["python3", "backend.py"],
				...config,
			}),
		);
		return path;
	}
	const bundle = source("v1");
	const options = { root, bundle, id: "A" };
	async function open(extra = {}) {
		const runtime = await createRuntime({ ...options, ...extra });
		running.push(runtime);
		return runtime;
	}
	return { open, source, options };
}

async function request(runtime, path = "/api/state") {
	const lease = await runtime.acquire();
	try {
		const req = http.get({
			socketPath: lease.socketPath,
			path,
			agent: false,
			signal: AbortSignal.timeout(3000),
		});
		const [response] = await once(req, "response");
		let text = "";
		for await (const chunk of response) text += chunk;
		return JSON.parse(text);
	} finally {
		lease.release();
	}
}

async function until(predicate) {
	const deadline = performance.now() + 5000;
	while (!predicate()) {
		assert.ok(
			performance.now() < deadline,
			`Timed out waiting for ${predicate}`,
		);
		await delay(10);
	}
}

test("two windows share one launch, leases and reattachment protect it from idle expiry", async (t) => {
	const { open } = fixture(t);
	const runtime = await open({ idleMs: 30 });
	const first = runtime.attach(),
		second = runtime.attach();
	const [a, b] = await Promise.all([runtime.acquire(), runtime.acquire()]);
	assert.equal(a.socketPath, b.socketPath);
	const { pid } = await request(runtime);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	first();
	a.release();
	t.mock.timers.tick(70);
	assert.equal((await request(runtime)).pid, pid);
	second();
	t.mock.timers.tick(70);
	assert.equal((await request(runtime)).pid, pid);
	b.release();
	const detach = runtime.attach();
	t.mock.timers.tick(70);
	assert.equal((await request(runtime)).pid, pid);
	detach();
	t.mock.timers.tick(30);
	t.mock.timers.reset();
	await until(() => !fs.existsSync(a.socketPath));
	assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
	const next = await runtime.acquire();
	assert.notEqual(next.socketPath, a.socketPath);
	next.release();
	await runtime.close();
	await assert.rejects(runtime.acquire(), /unavailable/);
});

test("one published bundle, independent pins and rollback with current receipts", async (t) => {
	const { open, source, options } = fixture(t);
	const [a, b] = await Promise.all([open(), open({ id: "B" })]);
	assert.equal(a.bundle, b.bundle);
	assert.notEqual(a.bundle, options.bundle);
	const v2 = source("v2");
	const before = await request(a, "/add/old");
	const other = await request(b, "/add/other");
	const detach = a.attach();
	await assert.rejects(a.switchTo(v2), /Detach/);
	detach();
	const stream = await a.acquire();
	const update = a.switchTo(v2);
	await assert.rejects(a.acquire(), /unavailable/);
	assert.throws(() => a.attach(), /unavailable/);
	stream.release();
	await update;
	const current = await request(a, "/add/new");
	assert.equal(current.version, "v2");
	assert.notEqual(current.data, before.data);
	assert.deepEqual(current.keys, ["new", "old"]);
	assert.deepEqual(await request(b), other);
	await a.close();
	const reopened = await open();
	assert.equal(reopened.version, "v2");
	assert.equal((await request(reopened)).data, current.data);
	fs.writeFileSync(
		join(options.bundle, "frontend/index.html"),
		"modified source",
	);
	await reopened.switchTo(options.bundle);
	assert.equal(
		fs.readFileSync(join(reopened.bundle, "frontend/index.html"), "utf8"),
		"v1",
	);
	assert.deepEqual((await request(reopened, "/add/new")).keys, current.keys);
	assert.deepEqual(await request(b), other);
	await Promise.all([reopened.switchTo(v2), b.switchTo(v2)]);
	assert.equal(reopened.bundle, b.bundle);
	assert.deepEqual((await request(b)).keys, other.keys);
});

test("web-only bundles, refused formats and unhealthy candidates", async (t) => {
	const { open, source, options } = fixture(t);
	const web = source("web", { command: undefined });
	const runtime = await open({ bundle: web });
	await assert.rejects(runtime.acquire(), /no backend/);
	await runtime.switchTo(options.bundle);
	const original = await request(runtime, "/add/base");
	await assert.rejects(
		runtime.switchTo(source("wrong", { format: 2 })),
		/Incompatible/,
	);
	await assert.rejects(
		runtime.switchTo(source("different", { id: "other" })),
		/Incompatible/,
	);
	await assert.rejects(runtime.switchTo(source("unhealthy")), /503/);
	await assert.rejects(runtime.switchTo(source("failed-exit")), /exited/);
	await assert.rejects(
		runtime.switchTo(source("missing", { command: ["./missing"] })),
		/ENOENT/,
	);
	assert.equal(runtime.version, "v1");
	assert.equal((await request(runtime)).data, original.data);
	assert.deepEqual((await request(runtime)).keys, original.keys);
	await runtime.switchTo(web);
	assert.equal(runtime.version, "web");
});

test("a crashed backend is reaped and starts fresh on the next request", async (t) => {
	const { open } = fixture(t);
	const runtime = await open();
	const before = await request(runtime, "/add/base");
	await assert.rejects(request(runtime, "/crash"), { code: "ECONNRESET" });
	await until(() => !fs.existsSync(`/proc/${before.pid}`));
	const after = await request(runtime);
	assert.notEqual(after.pid, before.pid);
	assert.deepEqual(after.keys, before.keys);
});

test("bounded health and shutdown failures leave the old pin in place", async (t) => {
	const { open, source } = fixture(t);
	const runtime = await open();
	await assert.rejects(runtime.switchTo(source("hung")), /timeout|timed out/i);
	await assert.rejects(runtime.switchTo(source("stubborn")), /did not stop/);
	assert.equal((await request(runtime)).version, "v1");
});

// Intercept the existing recovery writer in a disposable desktop process.
// Each cut kills the real host without running cleanup or a shutdown hook.
function host(options, program) {
	return spawn(
		process.execPath,
		[
			"--input-type=commonjs",
			"-e",
			`
		const fs = require("node:fs");
		const http = require("node:http");
		const {createRuntime} = require("./runtime.cjs");
		createRuntime(${JSON.stringify(options)}).then(async runtime => {
			${program}
		});
	`,
		],
		{
			cwd: import.meta.dirname,
			stdio: ["ignore", "ignore", "inherit"],
			env: { PATH: process.env.PATH },
		},
	);
}

for (const cut of ["before rename", "after rename", "after sync"]) {
	test(`host dies ${cut} and reopens a complete selection`, async (t) => {
		const { open, source, options } = fixture(t);
		const runtime = await open();
		const old = await request(runtime, "/add/base");
		await runtime.close();
		const v2 = source("v2");
		const processUnderTest = host(
			options,
			`
			const rename=fs.renameSync, sync=fs.fsyncSync;
			const stop=where=>{ if (where===${JSON.stringify(cut)}) process.kill(process.pid,"SIGKILL"); };
			fs.renameSync=(...args)=>{
				stop("before rename");
				rename(...args);
				stop("after rename");
				fs.fsyncSync=(fd)=>{sync(fd);stop("after sync");};
			};
			await runtime.switchTo(${JSON.stringify(v2)});
			await runtime.close();
		`,
		);
		assert.deepEqual(await once(processUnderTest, "exit"), [null, "SIGKILL"]);
		const next = await open();
		const state = await request(next, "/add/next");
		const changed = cut !== "before rename";
		assert.equal(next.version, changed ? "v2" : "v1");
		assert.equal(state.version, next.version);
		assert.equal(state.data !== old.data, changed);
		assert.deepEqual(state.keys, ["base", "next"]);
		assert.deepEqual(
			fs
				.readdirSync(join(options.root, "instances", "A"))
				.filter((name) => name.startsWith("data-")),
			[state.data.split("/").at(-1)],
		);
	});
}

test("failed sync after rename refuses requests until selection is settled", async (t) => {
	const { open, source } = fixture(t);
	const runtime = await open();
	await request(runtime, "/add/base");
	const sync = fs.fsyncSync;
	const mock = t.mock.method(fs, "fsyncSync", (fd) => {
		if (fs.fstatSync(fd).isDirectory()) throw Error("Failed directory sync");
		sync(fd);
	});
	await assert.rejects(runtime.switchTo(source("v2")), /uncertain/);
	mock.mock.restore();
	await assert.rejects(runtime.acquire(), /unavailable/);
	assert.throws(() => runtime.attach(), /unavailable/);
	await runtime.close();
	const fresh = await open();
	assert.equal(fresh.version, "v2");
	assert.deepEqual((await request(fresh)).keys, ["base"]);
});

test("a backend finishing a write after desktop death excludes the next owner", async (t) => {
	const { open, source, options } = fixture(t);
	const runtime = await open();
	const { data } = await request(runtime);
	await runtime.close();
	const instance = join(options.root, "instances", "A");
	const child = host(
		options,
		`
		const lease=await runtime.acquire();
		http.get({socketPath:lease.socketPath,path:"/add/held",agent:false});
	`,
	);
	const exited = once(child, "exit");
	try {
		await until(() => fs.existsSync(join(data, "writing")));
		child.kill("SIGKILL");
		await exited;
		await until(() => fs.existsSync(join(data, "disconnected")));
		assert.equal(
			spawnSync("/usr/bin/flock", ["-n", instance, "true"]).status,
			1,
		);
	} finally {
		child.kill("SIGKILL");
		fs.writeFileSync(join(data, "finish"), "");
	}
	const fresh = await open();
	await fresh.switchTo(source("v2"));
	assert.deepEqual((await request(fresh)).keys, ["held"]);
});

test("close waits for a draining switch and rejects new work", async (t) => {
	const { open, source } = fixture(t);
	const runtime = await open();
	const lease = await runtime.acquire();
	const switching = runtime.switchTo(source("v2"));
	const closing = runtime.close();
	await assert.rejects(runtime.acquire(), /unavailable/);
	lease.release();
	await Promise.all([switching, closing]);
	const fresh = await open();
	assert.equal(fresh.version, "v2");
});

test("a pin write failure before rename keeps the previous data writable", async (t) => {
	const { open, source } = fixture(t);
	const runtime = await open();
	const old = await request(runtime, "/add/base");
	const mock = t.mock.method(fs, "fsyncSync", () => {
		throw Error("Disk full");
	});
	await assert.rejects(runtime.switchTo(source("v2")), /Disk full/);
	mock.mock.restore();
	const current = await request(runtime, "/add/later");
	assert.equal(current.data, old.data);
	assert.deepEqual(current.keys, ["base", "later"]);
});

test("production pins settle a lost switch reply by request ID before admitting the new version", async (t) => {
	const { open, options, source } = fixture(t);
	const install = (version, bundle) => {
		const path = join(options.root, "versions", "sample", version);
		fs.cpSync(bundle, path, { recursive: true });
		return path;
	};
	const first = install("v1", options.bundle);
	const second = install("v2", source("v2"));
	const attach = {
		app: "sample",
		version: "v1",
		requestId: crypto.randomUUID(),
	};
	const change = {
		app: "sample",
		previous: "v1",
		version: "v2",
		requestId: crypto.randomUUID(),
	};
	const pin = () =>
		JSON.parse(
			fs.readFileSync(join(options.root, "instances", "A", ".active-pin.json")),
		);
	const runtime = await open({ bundle: first, selection: attach });
	const initial = pin();
	assert.equal(initial.requestId, attach.requestId);
	assert.equal(runtime.bundle, first);
	await request(runtime, "/add/start");
	const sync = fs.fsyncSync;
	const fail = t.mock.method(fs, "fsyncSync", (fd) => {
		if (fs.fstatSync(fd).isDirectory()) throw Error("Directory sync failed");
		sync(fd);
	});
	await assert.rejects(runtime.switchTo(second, change.requestId), {
		uncertain: true,
	});
	fail.mock.restore();
	await assert.rejects(runtime.acquire(), /unavailable/);
	const selected = pin();
	assert.equal(selected.requestId, change.requestId);
	assert.notEqual(selected.generation, initial.generation);
	await runtime.close();
	await assert.rejects(
		open({ bundle: first, selection: { app: "sample", previous: "v1" } }),
		/approved catalog/,
	);
	const recovered = await open({ bundle: second, selection: change });
	assert.equal(recovered.requestId, change.requestId);
	assert.equal(recovered.version, "v2");
	assert.equal(recovered.bundle, second);
	assert.deepEqual((await request(recovered)).keys, ["start"]);
	assert.deepEqual(pin(), selected);
	await recovered.close();
	const rollback = await open({
		bundle: first,
		selection: {
			app: "sample",
			previous: "v2",
			version: "v1",
			requestId: crypto.randomUUID(),
		},
	});
	const id = crypto.randomUUID();
	await rollback.switchTo(first, id);
	assert.equal(pin().requestId, id);
	assert.deepEqual((await request(rollback)).keys, ["start"]);
});

test("initial selection is the only production operation allowed to create a pin", async (t) => {
	const { open, options } = fixture(t);
	const bundle = join(options.root, "versions", "sample", "v1");
	fs.cpSync(options.bundle, bundle, { recursive: true });
	const selection = { app: "sample", previous: "v1" };
	await assert.rejects(open({ bundle, selection }), /Missing app selection/);
	const requestId = crypto.randomUUID();
	await assert.rejects(
		open({ bundle, selection: { ...selection, requestId, version: "v1" } }),
		/Missing app selection/,
	);
	const runtime = await open({
		bundle,
		selection: { app: "sample", requestId, version: "v1" },
	});
	await assert.rejects(
		runtime.switchTo(options.bundle, crypto.randomUUID()),
		/registration/,
	);
	assert.equal(runtime.requestId, requestId);
});
