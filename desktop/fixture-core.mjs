import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export function status(profile) {
	const result = spawnSync(
		resolve("target/debug/rig"),
		["core", "status", "--profile", profile],
		{
			env: { HOME: profile },
			encoding: "utf8",
			timeout: 2000,
		},
	);
	if (result.status === 0) return JSON.parse(result.stdout).pid;
}

// Synchronous so fixtures can seed pages before handing the profile to
// Electron. Trial runs the real storage service with automatic jobs held.
export function serve(profile, env = {}, trial = true) {
	mkdirSync(profile, { recursive: true, mode: 0o700 });
	const service = spawn(
		resolve("target/debug/rig-core"),
		["serve", "--profile", profile, ...(trial ? ["--trial"] : [])],
		{ env: { HOME: profile, ...env }, stdio: ["ignore", "ignore", "inherit"] },
	);
	const exited = once(service, "exit");
	const deadline = performance.now() + 3500;
	while (status(profile) !== service.pid) {
		if (performance.now() >= deadline) {
			service.kill("SIGKILL");
			assert.fail("Fixture Core did not start");
		}
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
	}
	return {
		pid: service.pid,
		async stop(signal = "SIGTERM") {
			service.kill(signal);
			return exited;
		},
	};
}
