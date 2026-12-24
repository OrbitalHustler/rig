// Checkout only. Electron keeps its normal Ctrl+C and save-veto behavior.
// The profile lock lets an existing Core keep ownership.
const { spawn } = require("node:child_process");
const { join } = require("node:path");
const { app } = require("electron");

require("./main.cjs");
if (app.hasSingleInstanceLock()) {
	spawn(
		join(__dirname, "../target/debug/rig-core"),
		[
			"serve",
			"--profile",
			app.getPath("userData"),
			"--parent",
			String(process.pid),
		],
		{ detached: true, stdio: ["ignore", "ignore", "inherit"] },
	).unref();
}
