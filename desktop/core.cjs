const childProcess = require("node:child_process");
const { createInterface } = require("node:readline");
const { resolve } = require("node:path");

// Send values through Electron. Rejected IPC promises lose custom fields.
function saveResult(reply) {
	if (reply.value) return reply.value;
	if (reply.outcome === "notDispatched" || reply.outcome === "rejected")
		return reply.outcome;
	return "unknown";
}

// Keep one request in flight. The bridge selects the profile Core per page
// operation and keeps native actions local. Only the editor can retry a draft.
function start(database, changed) {
	const child = childProcess.spawn(
		resolve(__dirname, "../target/debug/rig-core"),
		["bridge", database, "--subscribe"],
		{
			env: {
				RIG_EDITOR_PID: String(process.pid),
				...Object.fromEntries(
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
			},
			// Terminal Ctrl+C belongs to Electron. Keep storage alive through
			// the final writes, then close stdin and wait for exit in stop().
			detached: true,
			stdio: ["pipe", "pipe", "inherit"],
		},
	);
	const ready = Promise.withResolvers();
	// Bound startup even if subscription authorization stalls.
	const timeout = setTimeout(() => child.kill("SIGKILL"), 4000);
	let pending;
	let nextId = 0;
	const closed = new Promise((resolve) =>
		child.once("close", () => {
			clearTimeout(timeout);
			ready.resolve(false);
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
			if (reply.event === "change") {
				clearTimeout(timeout);
				ready.resolve(true);
				changed(reply.sequence);
				return;
			}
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
		ready: ready.promise,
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

// Start on the first foreground request. Only a reaped child can be
// replaced. Probes observe current without acquiring a new connection.
function supervise(database, changed, launch = start) {
	let current;
	let timer;
	let paused = false;
	let delay = 100;
	function schedule() {
		if (paused || current || timer) return;
		timer = setTimeout(connect, delay);
		delay = Math.min(delay * 2, 2000);
	}
	function connect() {
		clearTimeout(timer);
		timer = undefined;
		if (paused || current) return current;
		try {
			const child = launch(database, changed);
			current = child;
			child.ready.then((ok) => {
				if (ok) delay = 100;
			});
			child.closed.then(() => {
				current = undefined;
				schedule();
			});
			return child;
		} catch {
			schedule();
		}
	}
	return {
		get current() {
			return current;
		},
		async acquire() {
			const child = current ?? connect();
			if (child && (await child.ready) && child === current) return child;
			throw new Error("Page storage unavailable");
		},
		pause() {
			paused = true;
			clearTimeout(timer);
			timer = undefined;
		},
		resume() {
			paused = false;
			schedule();
		},
	};
}

module.exports = { supervise, start };
