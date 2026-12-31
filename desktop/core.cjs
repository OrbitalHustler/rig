const childProcess = require("node:child_process");
const { Duplex } = require("node:stream");
const { statSync } = require("node:fs");
const { createConnection } = require("node:net");
const { resolve } = require("node:path");

class Disconnected extends Error {}

function start(directory, changed, dashboard = () => {}, talk = () => {}) {
	const { dev, ino } = statSync(directory, { bigint: true });
	const socket = createConnection(`\0rig-read-${dev}-${ino}`);
	return session(socket, changed, dashboard, talk, directory);
}

// Registration can discover an identity. Subsequent sessions must pin it
// before publishing events or dispatching requests.
function relay(
	child,
	expected,
	changed,
	dashboard = () => {},
	talk = () => {},
) {
	const socket = Duplex.from({ readable: child.stdout, writable: child.stdin });
	child.once("error", () => socket.destroy());
	child.once("exit", () => socket.destroy());
	socket.once("close", () => child.kill());
	return session(socket, changed, dashboard, talk, null, expected);
}

function session(socket, changed, dashboard, talk, directory, expected) {
	socket.pause();
	const ready = Promise.withResolvers();
	const closed = Promise.withResolvers();
	const pending = new Map();
	// Bound ordinary work here so Core can always read EOF and a leave.
	// Sequence numbers are assigned before queuing. A late follow loses
	// to a newer leave even if its frame had to wait for a slot.
	const waiting = [];
	let active = 0;
	let next = 0;
	let size;
	let helper;
	function abort() {
		socket.destroy();
	}
	socket.once("error", abort);
	socket.once("close", () => {
		helper?.kill("SIGKILL");
		ready.resolve(false);
		for (const { reject, timeout } of pending.values()) {
			clearTimeout(timeout);
			reject(new Disconnected());
		}
		pending.clear();
		waiting.length = 0;
		closed.resolve();
	});
	let identity;
	if (directory === null) {
		// A cold connection can include a staged release transfer.
		const deadline = setTimeout(abort, 180000);
		socket.once("close", () => clearTimeout(deadline));
		socket.on("readable", function greet() {
			const bytes = socket.read(40);
			if (!bytes) return;
			clearTimeout(deadline);
			socket.off("readable", greet);
			const hello = bytes.toString();
			if (!/^RIG1[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(hello))
				return abort();
			identity = hello.slice(4);
			if (expected !== null && expected !== identity) return abort();
			socket.on("readable", receive);
			ready.resolve(true);
			receive();
		});
	} else {
		// Only the greeting helper reads until it acknowledges the same socket.
		socket.once("connect", () => {
			helper = childProcess.spawn(
				resolve(__dirname, "../target/debug/rig-core"),
				["window", directory],
				{
					stdio: [socket, "ignore", "ignore"],
					env: {},
					timeout: 4500,
					killSignal: "SIGKILL",
				},
			);
			helper.on("error", abort);
			helper.once("exit", (code) => {
				helper = undefined;
				if (code !== 0 || socket.destroyed) return abort();
				socket.on("readable", receive);
				ready.resolve(true);
			});
		});
	}
	function receive() {
		try {
			while (true) {
				if (size === undefined) {
					const prefix = socket.read(4);
					if (!prefix) return;
					size = prefix.readUInt32BE();
					if (!size || size > 256 * 1024 * 1024) return abort();
				}
				const frame = socket.read(size);
				if (!frame) return;
				size = undefined;
				const reply = JSON.parse(frame);
				if (Number.isSafeInteger(reply.changed)) {
					changed(reply.changed);
					dashboard();
					continue;
				}
				if (reply.talk) {
					talk(reply.talk);
					continue;
				}
				if (reply.dashboardChanged) {
					dashboard();
					continue;
				}
				const call = pending.get(reply.id);
				if (!call) return abort();
				pending.delete(reply.id);
				if (!call.leave) {
					if (waiting.length) waiting.shift()();
					else active--;
				}
				clearTimeout(call.timeout);
				if (reply.error) call.reject(new Error("Page operation failed"));
				else call.resolve(reply.value);
			}
		} catch {
			abort();
		}
	}
	return {
		get identity() {
			return identity;
		},
		ready: ready.promise,
		closed: closed.promise,
		request(operation) {
			return new Promise((resolve, reject) => {
				if (
					socket.destroyed ||
					(directory === null && (!identity || identity !== expected))
				)
					throw new Disconnected();
				const id = ++next;
				const data = Buffer.from(JSON.stringify({ id, ...operation }));
				if (data.length > 64 * 1024 * 1024)
					throw new Error("Page request too large");
				const prefix = Buffer.alloc(4);
				prefix.writeUInt32BE(data.length);
				// Provider work has a 12 s budget in Core. A receipt read waits
				// behind its claim. Local work never waits on that lane.
				const provider =
					operation.op === "talk" ||
					(operation.op === "act" &&
						operation.request.kind !== "edit" &&
						(operation.request.kind !== "read" || operation.request.client));
				const leave =
					operation.op === "talk" &&
					operation.talk.kind === "follow" &&
					operation.talk.turn === null;
				pending.set(id, {
					leave,
					resolve,
					reject,
					timeout: setTimeout(
						abort,
						["conversation", "suggestTitles", "summarizeNode"].includes(
							operation.op,
						)
							? 125000
							: operation.op === "usage"
								? 10000
								: provider
									? 15000
									: 5000,
					),
				});
				function send() {
					socket.write(prefix);
					socket.write(data);
				}
				if (leave) send();
				else if (active === 4) waiting.push(send);
				else {
					active++;
					send();
				}
			});
		},
		stop() {
			abort();
			return closed.promise;
		},
	};
}

// An outage before the first read and one between two edits use the same path.
function supervise(
	directory,
	changed,
	launch = start,
	connected = () => {},
	dashboard = () => {},
	talk = () => {},
) {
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
			const session = launch(directory, changed, dashboard, talk);
			current = session;
			session.ready.then((ok) => {
				if (ok) {
					delay = 100;
					connected(true);
				}
			});
			session.closed.then(() => {
				current = undefined;
				connected(false);
				schedule();
			});
			return session;
		} catch {
			schedule();
		}
	}
	return {
		get current() {
			return current;
		},
		async acquire() {
			const session = current ?? connect();
			if (session && (await session.ready) && session === current)
				return session;
			throw new Disconnected();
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

module.exports = { supervise, start, relay, Disconnected };
