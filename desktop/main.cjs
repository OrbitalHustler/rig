const { spawn } = require("node:child_process");
const { app, BrowserWindow, Menu, ipcMain } = require("electron");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { createServer } = require("node:net");
const { isDeepStrictEqual } = require("node:util");
const { mkdirSync, realpathSync } = fs;
const { join, dirname } = require("node:path");
const { pathToFileURL } = require("node:url");
const start = require("./core.cjs");

const profileDirectory = require("./profile.cjs");

let directory, pin;
try {
	directory = profileDirectory(process.env, dirname(__dirname));
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	pin = profileDirectory.pin(directory);
} catch (error) {
	console.error("Cannot open Rig profile.", error.message);
	process.exit(1);
}
app.setName("Rig");
app.setDesktopName("dev.rig.Rig.desktop");
app.setPath("userData", directory);
if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(openWindow);

// Each fresh caller would otherwise adopt whatever now occupies the path.
// Recheck reads on return. A confirmed effect still counts after a swap.
function boundedJob(binary, args, timeout, input, signal) {
	const [command, action] = args;
	const activity = binary === "rig-pages" && command === "--activity";
	const mutation =
		(command === "conversation" && action === "send") ||
		(command === "wake" && action === "submit");
	const limit = (activity ? 1 : 8) * 1024 * 1024;
	pin.verify();
	const child = spawn(join(__dirname, "../target/debug", binary), args, {
		signal,
		env: { HOME: process.env.HOME },
		// Keep admitted mutations alive across terminal Ctrl+C.
		detached: mutation || (binary === "rig-pages" && !activity),
		stdio: ["pipe", "pipe", "ignore"],
		timeout,
		killSignal: "SIGKILL",
	});
	const closed = new Promise((resolve) => {
		const chunks = [];
		let bytes = 0;
		let failed = false;
		child.on("error", () => {
			failed = true;
		});
		function abort() {
			failed = true;
			child.kill("SIGKILL");
		}
		child.stdout.on("error", abort);
		child.stdout.on("data", (chunk) => {
			if (failed) return;
			bytes += chunk.length;
			if (bytes > limit) return abort();
			chunks.push(chunk);
		});
		child.once("close", (code) =>
			resolve({
				code: failed ? null : code,
				stdout: Buffer.concat(chunks).toString(),
			}),
		);
	});
	// Early CLI exit can close stdin. Only the process result can prove refusal.
	child.stdin.on("error", () => {}).end(input);
	return {
		child,
		closed: closed.then((result) => {
			// Journal storage distinguishes reads from commits in its pipeline.
			if (!mutation && (binary === "rig" || activity)) pin.verify();
			return result;
		}),
	};
}

function openWindow() {
	Menu.setApplicationMenu(null);
	const win = new BrowserWindow({
		title: "Rig",
		icon: join(__dirname, "rig.png"),
		width: 1120,
		height: 760,
		minWidth: 560,
		minHeight: 360,
		backgroundColor: "#181b21",
		webPreferences: {
			preload: join(__dirname, "preload.cjs"),
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			spellcheck: false,
		},
	});
	const contents = win.webContents;
	const file = join(__dirname, "../target/desktop/index.html");
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	contents.on("will-navigate", (event) => event.preventDefault());
	contents.session.setPermissionRequestHandler(
		(_contents, _permission, callback) => callback(false),
	);
	function trusted(event) {
		return (
			event.sender === contents &&
			event.senderFrame === contents.mainFrame &&
			event.senderFrame.url === pathToFileURL(file).href
		);
	}

	let core;
	let stopping = false;
	// Activity never enters the foreground child or its request queue.
	let probe;
	ipcMain.handle("activity", async (event, page) => {
		if (
			!trusted(event) ||
			stopping ||
			probe ||
			!Number.isSafeInteger(page) ||
			page < 1
		)
			return;
		try {
			probe = boundedJob(
				"rig-pages",
				["--activity", pin.database, String(page)],
				1500,
			);
			const { code, stdout } = await probe.closed;
			if (code !== 0) return;
			return JSON.parse(stdout);
		} catch {
			return;
		} finally {
			probe = undefined;
		}
	});
	// A background read may finish ahead of a foreground request. Never
	// queue foreground writes behind one another or consume a preview here.
	let refreshing;
	let foreground = false;
	ipcMain.handle("summaries", (event) => {
		if (trusted(event)) return summaries();
	});
	// A replacement bridge must finish bootstrap against the window's
	// original files before it receives any pending mutation.
	async function bridge(operation) {
		const listing = operation.op === "list";
		const pinned = pin.verify(listing);
		if (core) return core;
		const child = start(pin.database);
		core = child;
		child.closed.then(() => {
			core = undefined;
		});
		if (!pinned || !listing) {
			try {
				await child.request({ op: "list" });
				pin.verify();
			} catch (error) {
				await child.stop();
				throw error;
			}
		}
		return child;
	}
	async function request(operation) {
		let submitted = false;
		try {
			const child = await bridge(operation);
			if (stopping || core !== child) throw new Error("Unavailable");
			submitted = true;
			const value = await child.request(operation);
			pin.verify();
			return value;
		} catch (error) {
			if (operation.op === "save")
				return submitted ? "unknown" : "notDispatched";
			throw error;
		}
	}
	async function summaries() {
		if (stopping || foreground || refreshing || !core) return;
		refreshing = request({ op: "summaries" });
		try {
			return await refreshing;
		} catch {
			return;
		} finally {
			refreshing = undefined;
		}
	}
	function handle(channel, operation, present = (value) => value) {
		ipcMain.handle(channel, async (event, arg) => {
			if (stopping || foreground || !trusted(event))
				throw new Error("Unavailable");
			foreground = true;
			try {
				if (refreshing) await refreshing.catch(() => {});
				if (stopping) throw new Error("Unavailable");
				return present(await request(operation(arg)), arg);
			} finally {
				foreground = false;
			}
		});
	}
	handle("list", () => ({ op: "list" }));
	handle("remember", ({ tabs, selected, collapsed }) => ({
		op: "remember",
		layout: { tabs, selected, collapsed },
	}));
	handle("change", ({ kind, id, roots, parent, before, expected }) => ({
		op: "change",
		change: { kind, id, roots, parent, before, expected },
	}));
	handle("create", ({ token, parent }) => ({ op: "create", token, parent }));
	handle("save", ({ id, title, body }) => ({
		op: "save",
		page: { id, title, body },
	}));

	// Only main may supply a path or the frozen profile to the Rust child.
	let preview;
	let inventory;
	handle(
		"conversation",
		({ page, action, key, acknowledged, provider }) => {
			if (!Number.isSafeInteger(page)) throw new Error("Missing page");
			let request;
			const snapshot = inventory;
			inventory = undefined;
			switch (action) {
				case "browse":
					request = { action };
					break;
				case "link": {
					const item = snapshot?.candidates.find((item) => item.id === key);
					if (!item || snapshot.page !== page)
						throw new Error("Expired selection");
					request = {
						action,
						selection: { root: snapshot.root, id: item.id, cwd: item.cwd },
					};
					break;
				}
				case "start":
					if (!preview || preview.page !== page || preview.key !== key)
						throw new Error("Expired preview");
					request = {
						action,
						preview,
						acknowledged:
							Array.isArray(acknowledged) &&
							acknowledged.every((id) => typeof id === "string")
								? acknowledged
								: [],
					};
					break;
				case "preview":
					if (provider !== "claude" && provider !== "codex")
						throw new Error("Unknown provider");
					request = { action, provider };
					break;
				case "list":
					request = { action };
					break;
				case "open":
				case "check":
					if (typeof key !== "string") throw new Error("Missing conversation");
					request = { action, key };
					break;
				default:
					throw new Error("Unavailable");
			}
			preview = undefined;
			return { op: "conversation", page, request };
		},
		(result, { page }) => {
			if (result.candidates) {
				inventory = { page, root: result.root, candidates: result.candidates };
				return { candidates: result.candidates };
			}
			if (!result.preview) return result;
			preview = result.preview;
			const { key, cwd, profile } = preview;
			return profile.provider === "codex"
				? { key, cwd, profile: profile.root }
				: { key, cwd, nodes: dirname(cwd), profile: profile.name };
		},
	);

	let closing = false;
	let journal;
	try {
		journal = require("./journal.cjs")({
			profile: directory,
			verify: pin.verify,
			valid,
			closing: () => closing || stopping,
			run: (binary, args, input, signal) =>
				boundedJob(binary, args, 8000, input, signal).closed,
		});
	} catch {
		/* Retained installations may lack journal support. */
	}
	for (const channel of [
		"journal",
		"journalSource",
		"journalNow",
		"journalLinks",
		"journalAuto",
	]) {
		ipcMain.handle(channel, (event, id, to) => {
			if (!trusted(event) || closing || stopping || !journal)
				throw new Error("Journal unavailable");
			return journal[channel](id, to);
		});
	}
	// Keep daemon waits outside the storage queue and its health probe.
	const jobs = new Map();
	let submission;
	ipcMain.handle("notify", async (event, request) => {
		if (!trusted(event) || stopping || closing || submission) return;
		try {
			submission = submitWatch(request, () => stopping || closing);
			return await submission;
		} finally {
			submission = undefined;
		}
	});
	let inspection;
	ipcMain.handle("watches", async (event) => {
		if (!trusted(event) || stopping || closing || inspection) return;
		try {
			inspection = boundedJob(
				"rig",
				["wake", "list", "--profile", directory],
				3000,
			);
			const { code, stdout } = await inspection.closed;
			if (code !== 0) return;
			const { waits } = JSON.parse(stdout);
			if (!Array.isArray(waits)) return;
			return waits.map(savedWatch);
		} catch {
			return;
		} finally {
			inspection = undefined;
		}
	});
	const recovery = chatRecovery(directory, pin);
	const sendingTo = new Set();
	// A refusal can outlive failed cleanup. Only this window knows that
	// exact copy is safe to replace on the next explicit send.
	const unsent = new Map();
	ipcMain.handle("chatRecovery", (event, id, discard) => {
		if (
			!trusted(event) ||
			stopping ||
			closing ||
			!valid(id) ||
			sendingTo.has(id)
		)
			return;
		try {
			return discard === undefined
				? recovery.read(id)
				: recovery.clear(id, discard);
		} catch {
			return;
		}
	});
	ipcMain.handle("chat", async (event, action, id, client, text) => {
		const sending = action === "send";
		if (
			!trusted(event) ||
			stopping ||
			closing ||
			jobs.size >= 4 ||
			!valid(id) ||
			(sending
				? !validSend(client, text) || sendingTo.has(id)
				: action !== "read" && action !== "usage")
		)
			return { error: "Request unavailable" };
		if (sending) {
			try {
				recovery.prepare(id, { client, text }, unsent.get(id));
				unsent.delete(id);
			} catch {
				return {
					error:
						"Cannot save recovery copy. Check the original profile before retrying.",
				};
			}
			sendingTo.add(id);
		}
		function known(result) {
			if (sending && !recovery.clear(id, { client, text })) {
				if (result.error) unsent.set(id, { client, text });
				return {
					...result,
					warning:
						"Could not clear recovery copy. It may reappear after restart.",
				};
			}
			return result;
		}
		const args = ["conversation", action, id, "--profile", directory];
		if (sending) args.push("--client-id", client);
		let closed;
		try {
			const job = boundedJob("rig", args, 8000, sending ? text : undefined);
			closed = job.closed;
			jobs.set(closed, sending ? null : job.child);
			const { code, stdout } = await closed;
			if (sending && !job.child.pid)
				return known({ error: "Could not start sender." });
			if (code !== 0 && code !== 1) return {};
			const reply = JSON.parse(stdout);
			if (action === "usage") {
				if (code !== 0 || reply.id !== id || !valid(reply.threadId)) return {};
				const { input, cached, output, reasoning, total } = reply.usage;
				if (
					![input, output, total].every(Number.isSafeInteger) ||
					![cached, reasoning].every(
						(v) => v === null || Number.isSafeInteger(v),
					)
				)
					return {};
				return { usage: { input, cached, output, reasoning, total } };
			}
			if (code === 1)
				return typeof reply.error === "string" && reply.error
					? known({ error: reply.error })
					: {};
			if (reply.id === id && valid(reply.threadId)) {
				if (!sending && Array.isArray(reply.turns))
					return { turns: assignments(reply.turns) };
				if (
					sending &&
					reply.clientId === client &&
					reply.delivery === "queued" &&
					typeof reply.queueId === "string" &&
					reply.queueId.trim()
				)
					return known({ queued: true });
			}
		} catch {
			if (sending && !closed)
				return known({ error: "Could not start sender." });
			return {};
		} finally {
			if (sending) sendingTo.delete(id);
			jobs.delete(closed);
		}
		return {};
	});
	let registered;
	let acknowledge;
	async function stop(drained = false) {
		if (stopping) return;
		stopping = true;
		probe?.child.kill("SIGKILL");
		inspection?.child.kill("SIGKILL");
		for (const reader of jobs.values()) reader?.kill("SIGKILL");
		await Promise.allSettled([
			probe?.closed,
			inspection?.closed,
			submission,
			core?.stop(),
			journal?.stop(),
			...jobs.keys(),
		]);
		pin.close();
		if (drained) acknowledge?.("drained");
		if (!win.isDestroyed()) win.destroy();
		app.quit();
	}
	ipcMain.on("close-handler", (event) => {
		if (trusted(event)) registered = Symbol();
	});
	contents.on("did-start-navigation", (details) => {
		if (details.isMainFrame && !details.isSameDocument) registered = undefined;
	});
	ipcMain.on("drained", (event, ok) => {
		if (!closing || stopping || !trusted(event)) return;
		if (ok === true) void stop(true);
		else {
			acknowledge?.("veto");
			acknowledge = undefined;
			closing = false;
		}
	});
	function close(reply) {
		contents.send("close");
		closing = true;
		acknowledge = reply;
	}
	win.on("close", (event) => {
		event.preventDefault();
		if (closing || stopping) return;
		if (registered) close();
		else void stop();
	});
	// Electron's default Linux SIGINT handler is gone after the first
	// interrupt, even when a failed save vetoes that close.
	if (process.platform === "linux")
		process.on("SIGINT", () => {
			if (!win.isDestroyed()) win.close();
		});
	contents.on("render-process-gone", () => void stop());
	win.loadFile(file).catch(() => void stop());

	// A paused renderer may outlive a connection. Never queue more checks
	// behind it or let its eventual answer authorize a later request.
	let checking = false;
	const available = () =>
		registered &&
		!checking &&
		!closing &&
		!stopping &&
		contents.mainFrame.url === pathToFileURL(file).href;
	if (process.platform === "linux") {
		listen(async (op, current, reply) => {
			if (!available()) return reply("unavailable");
			const handler = registered;
			const storage = core;
			const valid = () =>
				current() &&
				available() &&
				handler === registered &&
				(op !== "probe" || storage === core);
			// Probe through the editor's own read slot. Its socket can expire
			// without cancelling the read or releasing a queued foreground save.
			if (op === "probe") {
				const result = await summaries();
				if (
					!valid() ||
					!Array.isArray(result?.pages) ||
					!Array.isArray(result.rows)
				)
					return reply("unavailable");
			}
			checking = true;
			let loaded;
			try {
				// Immediate evaluation can succeed even while JS is paused.
				loaded = await contents.mainFrame.executeJavaScript(`
					new Promise(resolve => setTimeout(() => {
						resolve(document.querySelector('[data-pages-loaded="true"]') !== null);
					}, 0))
				`);
			} finally {
				checking = false;
			}
			if (!valid() || loaded !== true) return reply("unavailable");
			if (op === "probe") reply("healthy");
			else close(reply);
		});
	}
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const valid = (value) => typeof value === "string" && uuid.test(value);

function validSend(client, text) {
	return (
		valid(client) &&
		typeof text === "string" &&
		text.isWellFormed() &&
		text.trim() &&
		Buffer.byteLength(text) <= 65536
	);
}

// The single desktop lock serializes publication and removal. Only a
// published copy permits dispatch. An abandoned temporary never does.
function chatRecovery(root, { verify, stamp }) {
	function file(id) {
		verify();
		if (id !== id.toLowerCase()) throw new Error("Invalid recovery scope");
		return join(root, `.chat-${id}.json`);
	}
	function read(id, suffix = "") {
		const path = file(id) + suffix;
		const stat = fs.lstatSync(path, { throwIfNoEntry: false });
		if (!stat) return null;
		// JSON can escape each byte of a 64 KiB reply as six characters.
		if (
			!stat.isFile() ||
			stat.nlink !== 1 ||
			stat.uid !== process.getuid() ||
			(stat.mode & 0o7777) !== 0o600 ||
			stat.size > 6 * 65536 + 256
		)
			throw new Error("Unsafe recovery copy");
		const data = new TextDecoder("utf-8", { fatal: true }).decode(
			fs.readFileSync(path),
		);
		const record = JSON.parse(data);
		if (
			record.profile !== stamp ||
			record.id !== id ||
			!validSend(record.client, record.text)
		)
			throw new Error("Invalid recovery copy");
		return { client: record.client, text: record.text };
	}
	return {
		read,
		prepare(id, message, unsent) {
			const existing = read(id);
			if (existing && !isDeepStrictEqual(existing, unsent))
				throw new Error("Unresolved send");
			const suffix = `.${randomUUID()}`;
			const temp = file(id) + suffix;
			const fd = fs.openSync(temp, "wx", 0o600);
			try {
				try {
					fs.writeFileSync(
						fd,
						JSON.stringify({ profile: stamp, id, ...message }),
					);
					fs.fsyncSync(fd);
				} finally {
					fs.closeSync(fd);
				}
				if (!isDeepStrictEqual(read(id, suffix), message))
					throw new Error("Unverified recovery copy");
				fs.renameSync(temp, file(id));
			} catch (error) {
				fs.unlinkSync(file(id) + suffix);
				throw error;
			}
		},
		clear(id, message) {
			try {
				if (!isDeepStrictEqual(read(id), message)) return false;
				fs.unlinkSync(file(id));
				return true;
			} catch {
				return false;
			}
		},
	};
}

function savedWatch({ worker, coordinator, task, state, deadlineMs }) {
	if (
		![worker, coordinator, task].every(valid) ||
		!["pending", "stopped", "uncertain", "queued", "observed"].includes(
			state,
		) ||
		!Number.isSafeInteger(deadlineMs) ||
		deadlineMs < 0 ||
		deadlineMs > 8640000000000000
	)
		throw new Error("Invalid watch");
	return { worker, coordinator, task, state, deadlineMs };
}

// Match the executor's exact client ID semantics across the entire snapshot.
function assignments(turns) {
	const counts = new Map();
	for (const { messages } of turns)
		for (const { role, clientId } of messages)
			if (role === "user")
				counts.set(clientId, (counts.get(clientId) ?? 0) + 1);
	return turns.map(({ id, status, messages }) => {
		const users = messages.filter((m) => m.role === "user");
		const user = users[0];
		const eligible =
			valid(id) &&
			["inProgress", "completed"].includes(status) &&
			users.length === 1 &&
			valid(user.clientId) &&
			counts.get(user.clientId) === 1 &&
			user.texts.some((text) => text.trim());
		const assignment = eligible
			? { task: user.clientId, turn: id, texts: user.texts }
			: undefined;
		return { id, status, messages, assignment };
	});
}

async function submitWatch(
	{ worker, coordinator, task, turn, texts, page },
	closing,
) {
	if (
		![worker, coordinator, task, turn].every(valid) ||
		worker.toLowerCase() === coordinator.toLowerCase() ||
		!Number.isSafeInteger(page) ||
		page < 1
	)
		return;
	async function cli(...args) {
		const { code, stdout } = await boundedJob("rig", args, 3000).closed;
		if (code !== 0) throw new Error("Command failed");
		return JSON.parse(stdout);
	}
	const profile = ["--profile", directory];
	try {
		const history = await cli("conversation", "read", worker, ...profile);
		if (closing() || history.id !== worker || !valid(history.threadId)) return;
		if (
			!assignments(history.turns).some((t) =>
				isDeepStrictEqual(t.assignment, { task, turn, texts }),
			)
		)
			return;
		const { conversations } = await cli("conversation", "list", ...profile);
		if (
			closing() ||
			![worker, coordinator].every((key) =>
				conversations.some((c) => c.id === key && c.page === page),
			)
		)
			return;
	} catch {
		return;
	}
	const key = [worker, "--client-id", task];
	for (const action of ["submit", "inspect"]) {
		if (closing()) break;
		try {
			const args =
				action === "submit"
					? ["--coordinator", coordinator, ...profile, "--timeout", "1200"]
					: profile;
			const wait = savedWatch(await cli("wake", action, ...key, ...args));
			if (
				wait.worker === worker &&
				wait.task === task &&
				(action === "inspect" || wait.coordinator === coordinator)
			)
				return wait;
		} catch {
			// A lost reply can hide a committed registration. Only inspect.
		}
	}
	return "unknown";
}

// Only the profile lock holder reaches here. Keep the socket private even
// for older profiles created with a permissive umask.
function listen(dispatch) {
	const unavailable = () => console.error("Rig desktop control unavailable.");
	try {
		const release = realpathSync.native(dirname(__dirname));
		const instance = randomUUID();
		const folder = join(directory, ".control");
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const fd = fs.openSync(
			folder,
			fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
		);
		const stat = fs.fstatSync(fd);
		if (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700)
			return unavailable();
		// Linux limits Unix socket paths to 107 bytes. Hold fd until exit.
		const path = `/proc/self/fd/${fd}/desktop.sock`;
		const old = fs.lstatSync(path, { throwIfNoEntry: false });
		if (old) {
			if (!old.isSocket() || old.uid !== process.getuid()) return unavailable();
			fs.unlinkSync(path);
		}
		const identity = {
			release,
			profile: directory,
			instance,
			pid: process.pid,
		};
		const server = createServer({ allowHalfOpen: true }, (socket) =>
			exchange(socket, identity, dispatch),
		);
		server.maxConnections = 8;
		server.on("error", unavailable);
		server.listen(path);
	} catch {
		unavailable();
	}
}

function exchange(socket, identity, dispatch) {
	const deadline = performance.now() + 2000;
	const current = () => !socket.destroyed && performance.now() < deadline;
	const timer = setTimeout(() => socket.destroy(), 2000);
	socket.on("close", () => clearTimeout(timer));
	socket.on("error", () => socket.destroy());
	const chunks = [];
	socket.on("data", (chunk) => {
		if (socket.bytesRead > 65536) socket.destroy();
		else chunks.push(chunk);
	});
	socket.on("end", async () => {
		try {
			const request = JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
			);
			const { op, profile, release, instance, nonce } = request;
			const probe = op === "probe" && instance === undefined;
			const close = op === "close" && instance === identity.instance;
			if (
				!current() ||
				profile !== identity.profile ||
				release !== identity.release ||
				typeof nonce !== "string" ||
				!/^[a-f0-9]{32}$/.test(nonce) ||
				!(probe || close)
			)
				return socket.destroy();
			await dispatch(op, current, (status) => {
				if (!socket.destroyed)
					socket.end(JSON.stringify({ ...identity, op, nonce, status }));
			});
			// Once dispatched, a drain belongs to the window even if
			// the deployer disconnects or stops waiting for the result.
			clearTimeout(timer);
			socket.setTimeout(15000, () => socket.destroy());
		} catch {
			socket.destroy();
		}
	});
}
