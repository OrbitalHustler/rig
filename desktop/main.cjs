const { spawn } = require("node:child_process");
const {
	app,
	BrowserWindow,
	Menu,
	ipcMain,
	screen,
	shell,
} = require("electron");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { createServer } = require("node:net");
const { isDeepStrictEqual } = require("node:util");
const { mkdirSync, realpathSync } = fs;
const { join, dirname, basename } = require("node:path");
const { pathToFileURL } = require("node:url");
const { supervise, Disconnected } = require("./core.cjs");
const createDiagnostics = require("./diagnostics.cjs");
const windowState = require("./window.cjs");
const profileDirectory = require("./profile.cjs");
const createJournal = require("./journal.cjs");
const records = require("./recovery.cjs");
const { validUUID: valid } = createJournal;

let directory;
try {
	directory = profileDirectory(process.env, dirname(__dirname));
	mkdirSync(directory, { recursive: true, mode: 0o700 });
} catch (error) {
	console.error("Cannot open Rig profile.", error.message);
	process.exit(1);
}
app.setName("Rig");
app.setDesktopName("dev.rig.Rig.desktop");
app.setPath("userData", directory);
if (require("./admission.cjs")(app)) {
	const release = dirname(__dirname);
	const diagnostics = createDiagnostics(
		directory,
		shell,
		basename(dirname(release)) === "releases"
			? basename(release)
			: "development",
		(message) => {
			// The installed editor has no terminal. Do not hold the drain open.
			const notice = spawn("notify-send", ["Rig", message], {
				stdio: "ignore",
				detached: true,
			});
			notice.on("error", () => console.error(message));
			notice.unref();
		},
	);
	app.whenReady().then(() => openWindow(diagnostics));
}

const database = join(directory, "pages.sqlite");
const validPage = (page) => Number.isSafeInteger(page) && page > 0;

function boundedJob(binary, args, timeout, input, signal) {
	// A hidden install read can restore a chat panel, including imported
	// bindings. Never run a native job from this disposable window.
	if (process.env.RIG_INSTALL_TRIAL) throw new Error("Installation trial");
	const [command, action] = args;
	const activity = binary === "rig-core" && command === "--activity";
	const mutation =
		(command === "conversation" && action === "send") ||
		(command === "wake" && action === "submit");
	const limit = (activity ? 1 : 8) * 1024 * 1024;
	const child = spawn(join(__dirname, "../target/debug", binary), args, {
		signal,
		env:
			command === "bridge"
				? Object.fromEntries(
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
					)
				: { HOME: process.env.HOME },
		// Keep admitted mutations alive across terminal Ctrl+C.
		detached: mutation || command === "bridge",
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
	return { child, closed };
}

function openWindow(diagnostics) {
	Menu.setApplicationMenu(null);
	const state = windowState(directory, screen);
	const win = new BrowserWindow({
		title: "Rig",
		icon: join(__dirname, "rig.png"),
		...state.options,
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

	// Keep log reads and acknowledgments out of the page save queue.
	for (const method of ["snapshot", "dismiss", "retry", "openFolder"]) {
		ipcMain.handle(`diagnostics:${method}`, (event, id) => {
			if (!trusted(event) || stopping)
				throw new Error("Diagnostics unavailable");
			return diagnostics[method](id);
		});
	}
	let stopping = false;
	function announce(name, value) {
		if (!stopping && !contents.isDestroyed()) contents.send(name, value);
	}
	const core = supervise(
		directory,
		(sequence) => announce("change", sequence),
		undefined,
		(ok) => announce("connection", ok),
		() => announce("dashboardChanged"),
	);
	let probe;
	ipcMain.handle("activity", async (event, page) => {
		if (
			!trusted(event) ||
			stopping ||
			probe ||
			(page !== null && !validPage(page))
		)
			return;
		try {
			probe = boundedJob(
				"rig-core",
				["--activity", database, page === null ? "all" : String(page)],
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
	async function readWindow(operation) {
		if (stopping || !core.current) return;
		try {
			return await (await core.acquire()).request(operation);
		} catch {
			return;
		}
	}
	const snapshot = () => readWindow({ op: "snapshot" });
	ipcMain.handle("snapshot", (event) => {
		if (trusted(event)) return snapshot();
	});
	ipcMain.handle("dashboard", (event) => {
		if (trusted(event)) return readWindow({ op: "dashboard" });
	});
	const decimal = (id) =>
		typeof id === "string" &&
		/^[1-9][0-9]*$/.test(id) &&
		Number.isSafeInteger(Number(id));
	ipcMain.handle("seeHistory", (event, id) => {
		if (trusted(event) && decimal(id))
			return readWindow({ op: "seeHistory", number: Number(id) });
	});
	ipcMain.handle("dashboardAction", async (event, click) => {
		if (
			!trusted(event) ||
			stopping ||
			!decimal(click?.id) ||
			!valid(click.turn) ||
			!decimal(click.history) ||
			!["Done", "Undo"].includes(click.action)
		)
			return "failed";
		const session = core.current;
		if (!session || !(await session.ready) || core.current !== session)
			return "failed";
		const { id, turn, history, action } = click;
		try {
			return await session.request({
				op: "dashboardAction",
				click: { id, turn, history, action },
			});
		} catch (error) {
			return error instanceof Disconnected ? "unknown" : "failed";
		}
	});

	let conversation;
	async function ask(operation) {
		if (conversation) throw new Error("Conversation busy");
		const input = `${JSON.stringify({ id: 1, ...operation })}\n`;
		conversation = boundedJob("rig-core", ["bridge", database], 120000, input);
		try {
			const { code, stdout } = await conversation.closed;
			if (code !== 0) throw new Error("Conversation interrupted");
			const reply = JSON.parse(stdout);
			if (reply.error) throw new Error("Conversation failed");
			return reply.value;
		} finally {
			conversation = undefined;
		}
	}

	function handle(channel, operation, present = (value) => value) {
		ipcMain.handle(channel, async (event, arg) => {
			if (stopping || !trusted(event)) throw new Error("Unavailable");
			const command = operation(arg);
			if (channel === "conversation") return present(await ask(command), arg);
			try {
				const session = await core.acquire();
				return present(await session.request(command), arg);
			} catch (error) {
				if (channel === "save")
					return error instanceof Disconnected ? "disconnected" : "rejected";
				if (channel === "list" && error instanceof Disconnected) return;
				throw error;
			}
		});
	}
	const drafts = records(directory, "draft");
	ipcMain.handle("checkpoint", (event, id, draft) => {
		if (
			stopping ||
			!trusted(event) ||
			!validPage(id) ||
			(draft !== null && draft?.latest?.id !== id)
		)
			return false;
		try {
			if (draft === null) drafts.remove(id);
			else drafts.write(id, draft);
			return true;
		} catch {
			return false;
		}
	});
	handle(
		"list",
		() => ({ op: "list" }),
		(result) => ({
			...result,
			drafts: fs.readdirSync(directory).flatMap((file) => {
				const found = /^\.draft-(\d+)\.json$/.exec(file);
				return found ? [drafts.read(found[1])] : [];
			}),
		}),
	);
	handle("remember", ({ tabs, selected, collapsed, resume }) => ({
		op: "remember",
		layout: { tabs, selected, collapsed, resume },
	}));
	handle(
		"change",
		({ treeVersion, kind, id, roots, parent, before, expected }) => ({
			treeVersion,
			op: "change",
			change: { kind, id, roots, parent, before, expected },
		}),
	);
	handle("create", ({ treeVersion, token, parent, copy }) => {
		if (
			copy !== undefined &&
			(typeof copy?.title !== "string" ||
				/[\r\n]/.test(copy.title) ||
				typeof copy.body !== "string")
		)
			throw new Error("Invalid page copy");
		return {
			op: "create",
			treeVersion,
			token,
			parent,
			copy: copy && { title: copy.title, body: copy.body },
		};
	});
	handle("pageHistory", (command) => ({ op: "pageHistory", command }));
	handle("save", ({ id, parent, title, body, revision }) => ({
		op: "save",
		page: { id, parent, title, body, revision },
	}));

	// Only main may supply a path or the frozen profile to the Rust child.
	let preview;
	let inventory;
	handle(
		"conversation",
		({ page, action, key, acknowledged, provider }) => {
			if (page !== null && !validPage(page)) throw new Error("Missing page");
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
					if (
						!preview ||
						(preview.nodes[0] ?? null) !== page ||
						preview.key !== key
					)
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
				: { key, cwd, trustRoot: dirname(cwd), profile: profile.name };
		},
	);

	let closing = false;
	const handoff = state.attach(app, win, () => closing || stopping);
	const journal = createJournal({
		profile: directory,
		closing: () => closing || stopping,
		run: (binary, args, input, signal) =>
			boundedJob(binary, args, 8000, input, signal).closed,
	});
	for (const channel of [
		"journal",
		"journalSource",
		"journalNow",
		"journalLinks",
		"journalAuto",
	]) {
		ipcMain.handle(channel, (event, id, to) => {
			if (!trusted(event) || closing || stopping)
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
			return waits.map(savedWatch);
		} catch {
			return;
		} finally {
			inspection = undefined;
		}
	});
	const sendingTo = new Set();
	// Only this window knows which interrupted records have a definite outcome.
	const resolved = new Map();
	const recovery = chatRecovery(directory, resolved);
	ipcMain.handle("chatRecovery", (event, id, request) => {
		if (!trusted(event) || stopping || !valid(id) || sendingTo.has(id)) return;
		try {
			if (request === undefined) return recovery.read(id);
			if (typeof request === "string") {
				recovery.save(id, request);
				return true;
			}
			return recovery.clear(id, request);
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
				recovery.prepare(id, { client, text });
			} catch {
				return { error: "Cannot save recovery copy." };
			}
			sendingTo.add(id);
		}
		function known(result) {
			if (sending) {
				resolved.set(id, { message: { client, text }, queued: result.queued });
				try {
					recovery.save(id, result.queued ? "" : text);
					if (result.error) return { ...result, saved: true };
				} catch {
					return {
						...result,
						warning: "Could not clear recovery copy. Retry saving.",
					};
				}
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
			if (code === 1)
				return action === "usage" ? {} : known({ error: reply.error });
			if (reply.id !== id) return {};
			if (action === "usage") return { usage: reply.usage };
			if (!sending) return { turns: assignments(reply.turns) };
			if (reply.clientId === client && reply.delivery === "queued")
				return known({ queued: true });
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
	async function stop(drained = false, failed = false) {
		if (stopping) return;
		stopping = true;
		core.pause();
		probe?.child.kill("SIGKILL");
		inspection?.child.kill("SIGKILL");
		for (const reader of jobs.values()) reader?.kill("SIGKILL");
		await Promise.allSettled([
			probe?.closed,
			inspection?.closed,
			submission,
			core.current?.stop(),
			conversation?.closed,
			journal.stop(),
			...jobs.keys(),
		]);
		if (openFailed) diagnostics.fail("startup");
		else diagnostics.stop();
		if (drained) acknowledge?.("drained");
		if (!win.isDestroyed()) win.destroy();
		if (failed) app.exit(1);
		else app.quit();
	}
	ipcMain.on("close-handler", (event) => {
		if (trusted(event)) registered = Symbol();
	});
	let openFailed = false;
	ipcMain.on("diagnostics:loaded", (event, ok) => {
		if (!trusted(event) || stopping) return;
		openFailed = !ok;
		if (ok) diagnostics.ready();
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
			core.resume();
		}
	});
	function close(reply) {
		contents.send("close");
		closing = true;
		core.pause();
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
	function lost(reason) {
		if (stopping) return;
		diagnostics.fail(reason);
		void stop(false, true);
	}
	contents.on("render-process-gone", () => lost("renderer"));
	win.loadFile(file).catch(() => lost("load"));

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
		listen(async (op, current, respond) => {
			const reply = (status) =>
				op === "probe"
					? respond(closing || stopping ? "closing" : status, handoff())
					: respond(status);
			if (!available()) return reply("unavailable");
			const handler = registered;
			const storage = core.current;
			const valid = () =>
				current() &&
				available() &&
				handler === registered &&
				(op !== "probe" || storage === core.current);
			// A probe shares the connection without holding up a save.
			if (op === "probe") {
				const result = await snapshot();
				if (!valid() || !result) return reply("unavailable");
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
		// Complete the first greeting while Chromium loads the editor.
		void core.acquire().catch(() => {});
	}
}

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
function chatRecovery(root, resolved) {
	const files = records(root, "chat");
	function read(id) {
		if (id !== id.toLowerCase()) throw new Error("Invalid recovery scope");
		const record = files.read(id);
		if (!record) return null;
		if (record.state === "editing") return record;
		if (!validSend(record.client, record.text))
			throw new Error("Invalid recovery copy");
		return { client: record.client, text: record.text };
	}
	function writable(id) {
		const existing = read(id);
		if (
			existing &&
			existing.state !== "editing" &&
			!isDeepStrictEqual(existing, resolved.get(id)?.message)
		)
			throw new Error("Unresolved send");
		return existing;
	}
	function publish(id, message) {
		files.write(id, message, () => resolved.set(id, { message }));
		resolved.delete(id);
	}
	return {
		read,
		prepare(id, message) {
			if (resolved.get(id)?.queued)
				throw new Error("Retry saving before sending");
			writable(id);
			publish(id, message);
		},
		save(id, text) {
			writable(id);
			if (text !== "") publish(id, { state: "editing", text });
			else {
				files.remove(id);
				resolved.delete(id);
			}
		},
		clear(id, message) {
			try {
				const existing = read(id);
				if (existing && !isDeepStrictEqual(existing, message)) return false;
				files.remove(id);
				return true;
			} catch {
				return false;
			}
		},
	};
}

function savedWatch({ worker, coordinator, task, state, deadlineMs }) {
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
	{ worker, coordinator, task, turn, texts },
	closing,
) {
	if (
		![worker, coordinator, task, turn].every(valid) ||
		worker.toLowerCase() === coordinator.toLowerCase()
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
		if (closing() || history.id !== worker) return;
		if (
			!assignments(history.turns).some((t) =>
				isDeepStrictEqual(t.assignment, { task, turn, texts }),
			)
		)
			return;
		const { conversations } = await cli(
			"conversation",
			"list",
			"--all",
			...profile,
		);
		if (
			closing() ||
			![worker, coordinator].every((key) =>
				conversations.some((c) => c.id === key),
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
			await dispatch(op, current, (status, activation) => {
				if (!socket.destroyed)
					socket.end(
						JSON.stringify({ ...identity, op, nonce, status, ...activation }),
					);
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
