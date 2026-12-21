const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { resolve } = require("node:path");

// Keep one request in flight. rig-pages selects the profile Core per page
// operation and keeps native actions local. Only the editor can retry a draft.
function start(database) {
	const child = spawn(
		resolve(__dirname, "../target/debug/rig-pages"),
		[database],
		{
			env: Object.fromEntries(
				[
					"HOME",
					"USER",
					"LANG",
					"SHELL",
					"XDG_RUNTIME_DIR",
					"XDG_CONFIG_HOME",
					"XDG_STATE_HOME",
					"XDG_DATA_HOME",
					"DISPLAY",
					"WAYLAND_DISPLAY",
					"XAUTHORITY",
					"DBUS_SESSION_BUS_ADDRESS",
				].map((key) => [key, process.env[key]]),
			),
			// Terminal Ctrl+C belongs to Electron. Keep storage alive through
			// the final writes, then close stdin and wait for exit in stop().
			detached: true,
			stdio: ["pipe", "pipe", "inherit"],
		},
	);
	let pending;
	let nextId = 0;
	const closed = new Promise((resolve) =>
		child.once("close", () => {
			pending?.reject(new Error("Page storage stopped"));
			resolve();
		}),
	);
	function abort() {
		child.kill();
	}
	child.on("error", abort);
	child.stdin.on("error", abort);
	child.stdout.on("error", abort);
	createInterface({ input: child.stdout }).on("line", (line) => {
		try {
			const reply = JSON.parse(line);
			if (!pending || pending.id !== reply.id) return abort();
			if (reply.error) pending.reject(new Error("Page operation failed"));
			else pending.resolve(reply.value);
			pending = undefined;
		} catch {
			abort();
		}
	});
	return {
		closed,
		request(operation) {
			if (pending) throw new Error("Page storage busy");
			return new Promise((resolve, reject) => {
				const id = ++nextId;
				pending = { id, resolve, reject };
				child.stdin.write(`${JSON.stringify({ id, ...operation })}\n`);
			});
		},
		stop() {
			child.stdin.end();
			return closed;
		},
	};
}

module.exports = start;
