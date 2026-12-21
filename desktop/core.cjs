const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { resolve } = require("node:path");

// Send values through Electron. Rejected IPC promises lose custom fields.
function saveResult(reply) {
	if (reply.value === null && Object.keys(reply).length === 2) return null;
	if (
		reply.error === true &&
		Object.keys(reply).length === 3 &&
		(reply.outcome === "notDispatched" || reply.outcome === "rejected")
	)
		return reply.outcome;
	return "unknown";
}

// Keep one request in flight. The bridge selects the profile Core per page
// operation and keeps native actions local. Only the editor can retry a draft.
function start(database) {
	const child = spawn(
		resolve(__dirname, "../target/debug/rig-core"),
		["bridge", database],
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
		pending?.reject(new Error("Invalid page reply"));
		pending = undefined;
		child.kill();
	}
	child.on("error", abort);
	child.stdin.on("error", abort);
	child.stdout.on("error", abort);
	createInterface({ input: child.stdout }).on("line", (line) => {
		try {
			const reply = JSON.parse(line);
			if (!pending || pending.id !== reply.id) return abort();
			if (pending.save) pending.resolve(saveResult(reply));
			else if (reply.error) pending.reject(new Error("Page operation failed"));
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
				pending = { id, resolve, reject, save: operation.op === "save" };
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
