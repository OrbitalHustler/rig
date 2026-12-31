const previews = require("./preview.cjs");
const { spawn } = require("node:child_process");
const {
	app,
	BrowserWindow,
	clipboard,
	ClipboardItem,
	dialog,
	nativeImage,
	Menu,
	ipcMain: ipc,
	screen,
	shell,
} = require("electron");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { createServer } = require("node:net");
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
	module.exports = start;
	start();
}
function start() {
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

const validPage = (page) => Number.isSafeInteger(page) && page > 0;

function boundedJob(binary, args, timeout, input, signal) {
	// A hidden install read can restore a chat panel, including imported
	// bindings. Never run a native job from this disposable window.
	if (process.env.RIG_INSTALL_TRIAL) throw new Error("Installation trial");
	const [command, action] = args;
	const mutation = command === "wake" && action === "submit";
	const limit = 8 * 1024 * 1024;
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
	const machine = require("./machines.cjs")(directory);
	Menu.setApplicationMenu(null);
	// These registrations belong to the window pair, not the lifetime of Electron.
	const cleanup = [];
	const ipcMain = {
		handle(channel, handler) {
			ipc.handle(channel, handler);
			cleanup.push(() => ipc.removeHandler(channel));
		},
		on(channel, handler) {
			ipc.on(channel, handler);
			cleanup.push(() => ipc.off(channel, handler));
		},
	};
	const state = windowState(directory, screen);
	// Only the checkout's disposable desktop harness may run local bundles.
	const fixture = process.env.RIG_APP_FIXTURE;
	const fixtureEnabled =
		fixture === join(directory, "apps") &&
		process.env.RIG_PROFILE_DIR === directory &&
		directory === join(process.env.HOME, "profile") &&
		/^\/tmp\/rig-editor-[^/]+\/profile$/.test(directory) &&
		fs.existsSync(join(__dirname, "../.git"));
	const productionApps =
		!machine.remote &&
		!fixtureEnabled &&
		!process.env.RIG_INSTALL_TRIAL &&
		!process.env.RIG_APP_HEALTH_CHECK;
	const options = {
		title: "Rig",
		frame: false,
		icon: join(__dirname, "rig.png"),
		...state.options,
		backgroundColor: "#181b21",
		webPreferences: {
			partition: machine.partition,
			preload: join(__dirname, "preload.cjs"),
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			spellcheck: false,
			additionalArguments: fixtureEnabled
				? ["--rig-app-fixture"]
				: productionApps
					? ["--rig-apps"]
					: [],
		},
	};
	const win = new BrowserWindow(options);
	const contents = win.webContents;
	previews.guard(contents);
	const file = join(__dirname, "../target/desktop/index.html");
	let second;
	let bounds;
	const url = pathToFileURL(file).href;
	contents.setWindowOpenHandler(({ url: target, frameName }) => {
		if (
			second ||
			stopping ||
			closing ||
			contents.mainFrame.url !== url ||
			target !== url ||
			frameName !== "rig-second"
		)
			return { action: "deny" };
		bounds = windowState(directory, screen, true);
		return {
			action: "allow",
			overrideBrowserWindowOptions: { ...options, ...bounds.options },
		};
	});
	contents.on("did-create-window", (child) => {
		second = child;
		previews.guard(child.webContents);
		// Chromium sizes a popup after construction. Apply the saved bounds at first paint.
		child.once("ready-to-show", () => {
			if (!child.isMaximized()) child.setBounds(bounds.options);
		});
		bounds.attach(app, child, () => closing || stopping);
		child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		child.webContents.on("will-navigate", (event, target) => {
			if (target !== url || child.webContents.getURL()) event.preventDefault();
		});
		child.webContents.on("render-process-gone", () => lost("renderer"));
		child.webContents.on(
			"did-fail-load",
			(_event, _code, _desc, _url, main) => {
				if (main) lost("load");
			},
		);
		child.on("close", (event) => {
			event.preventDefault();
			win.close();
		});
		child.on("closed", () => {
			second = undefined;
		});
	});
	contents.on("will-navigate", (event) => event.preventDefault());
	contents.session.setPermissionRequestHandler(
		(_contents, _permission, callback) => callback(false),
	);
	function trusted(event) {
		return (
			(event.sender === contents || event.sender === second?.webContents) &&
			event.senderFrame === event.sender.mainFrame &&
			event.senderFrame.url === pathToFileURL(file).href
		);
	}

	ipcMain.on("machines", (event) => {
		event.returnValue = trusted(event)
			? { active: machine.active, choices: machine.choices }
			: null;
	});
	cleanup.push(
		machine.watch(() =>
			announce("machinesChanged", {
				active: machine.active,
				choices: machine.choices,
			}),
		),
	);
	let switching;
	ipcMain.on("machine", (event, name) => {
		if (
			!trusted(event) ||
			closing ||
			stopping ||
			name === machine.active ||
			!machine.choices.includes(name)
		)
			return;
		switching = name;
		void close();
	});
	const transfer = machine.remote
		? async (operation) => (await core.acquire()).request(operation)
		: null;
	cleanup.push(
		previews.install(
			directory,
			trusted,
			ipcMain,
			contents.session.protocol,
			transfer,
		),
	);
	ipcMain.handle("copyFolder", (event, path) => {
		if (
			!trusted(event) ||
			stopping ||
			typeof path !== "string" ||
			!path.startsWith("/") ||
			path.includes("\0")
		)
			throw new Error("Unavailable");
		clipboard.writeText(path);
	});
	ipcMain.handle("workspaces", (event, refresh) => {
		if (trusted(event) && typeof refresh === "boolean")
			return readWindow({ op: "workspaces", refresh });
	});
	ipcMain.handle("copyNodeNumber", (event, id) => {
		if (!trusted(event) || !validPage(id) || stopping)
			throw new Error("Unavailable");
		clipboard.writeText(String(id));
	});
	ipcMain.on("frame", (event, action) => {
		if (!trusted(event) || stopping) return;
		if (action === "single" && event.sender === contents) second?.destroy();
		const target = event.sender === contents ? win : second;
		if (action === "other") {
			const other = target === win ? second : win;
			if (other?.isMinimized()) other.restore();
			other?.show();
			other?.focus();
		}
		if (action === "close") win.close();
		if (action === "minimize") target.minimize();
		if (action === "maximize") {
			if (target.isMaximized()) target.unmaximize();
			else target.maximize();
		}
	});

	// Keep log reads and acknowledgments out of the page save queue.
	for (const method of ["snapshot", "dismiss", "retry", "openFolder"]) {
		ipcMain.handle(`diagnostics:${method}`, (event, id) => {
			if (!trusted(event) || stopping)
				throw new Error("Diagnostics unavailable");
			return diagnostics[method](id);
		});
	}
	let stopping = false;
	const shots = require("./screenshots.cjs")(directory, nativeImage, transfer);
	const clean = () =>
		shots.clean().catch(() => console.warn("Screenshot cleanup deferred"));
	if (!machine.remote) {
		void clean();
		const cleaner = setInterval(clean, 3600000).unref();
		cleanup.push(() => clearInterval(cleaner));
	}
	ipcMain.handle("screenshot", async (event, op, value) => {
		if (!trusted(event) || stopping || closing) throw Error("Unavailable");
		if (op === "save") return shots.save(value);
		if (op === "preview") return shots.preview(value);
		if (op === "copy")
			return clipboard.write([
				new ClipboardItem({
					"image/png": await shots.original(value),
				}),
			]);
		throw Error("Invalid screenshot operation");
	});
	function announce(name, value) {
		if (stopping) return;
		if (!contents.isDestroyed()) contents.send(name, value);
		second?.webContents.send(name, value);
	}
	const core = supervise(
		directory,
		(sequence) => {
			announce("change", sequence);
			catalog?.sync();
		},
		machine.launch,
		(ok) => {
			announce("connection", ok);
			if (ok && apps) catalog?.sync();
		},
		() => announce("dashboardChanged"),
		(event) => announce("talkNews", event),
	);
	async function readWindow(operation) {
		if (stopping || !core.current) return;
		try {
			return await (await core.acquire()).request(operation);
		} catch {
			return;
		}
	}
	const snapshot = () => readWindow({ op: "snapshot" });
	const naming = new Map();
	async function readOnce(event, key, read) {
		if (
			!trusted(event) ||
			stopping ||
			closing ||
			process.env.RIG_INSTALL_TRIAL ||
			process.env.RIG_APP_HEALTH_CHECK ||
			naming.has(key)
		)
			throw Error("Reader unavailable");
		const controller = new AbortController();
		naming.set(key, controller);
		try {
			return await read(controller.signal);
		} finally {
			naming.delete(key);
		}
	}
	ipcMain.handle("refreshNode", async (event, node) => {
		if (!validPage(node)) throw Error("Invalid node");
		return readOnce(event, node, async (signal) => {
			const evidence = await readWindow({ op: "nodeReview", node });
			if (!evidence || signal.aborted) throw Error("Node unavailable");
			const result = await (await core.acquire()).request({
				op: "summarizeNode",
				data: evidence,
			});
			if (signal.aborted || closing || stopping) throw Error("Reader closed");
			return (await core.acquire()).request({
				op: "saveReview",
				node,
				evidence,
				...result,
			});
		});
	});
	cleanup.push(() => {
		for (const controller of naming.values()) controller.abort();
	});
	ipcMain.handle(
		"suggestTitles",
		async (event, { node, rig, hint, current, previous }) => {
			if (
				!(node === undefined
					? valid(rig)
					: validPage(node) && rig === undefined) ||
				typeof hint !== "string" ||
				hint.length > 400 ||
				typeof current !== "string" ||
				!Array.isArray(previous) ||
				previous.length > 6 ||
				previous.some((t) => typeof t !== "string" || t.length > 192)
			)
				throw Error("Invalid title request");
			return readOnce(event, rig ?? node, async (signal) => {
				const source = { op: "titleEvidence", node, rig };
				const evidence = await readWindow(source);
				if (!evidence || (evidence.title ?? "") !== current || signal.aborted)
					throw Error("Title unavailable");
				const choices = await (await core.acquire()).request({
					op: "suggestTitles",
					data: { evidence, hint, previous },
				});
				if (
					signal.aborted ||
					!require("node:util").isDeepStrictEqual(
						evidence,
						await readWindow(source),
					)
				)
					throw Error("Evidence changed");
				return choices;
			});
		},
	);
	const host = (root, production) =>
		require("./apps/host.cjs")({
			ipcMain,
			root,
			production,
			primary: win,
			trusted,
			snapshot,
		});
	let apps = fixtureEnabled ? host(fixture, false) : undefined;
	const catalog = productionApps
		? require("./apps/catalog.cjs")({
				directory,
				request: async (operation) => (await core.acquire()).request(operation),
				start(root) {
					apps = host(root, true);
					return apps;
				},
				changed: () => announce("app:catalog-changed"),
				closing: () => closing || stopping,
			})
		: undefined;
	ipcMain.on("app:catalog", (event) => {
		event.returnValue = trusted(event) && catalog ? catalog.read() : null;
	});
	ipcMain.handle("app:manage", (event, operation) => {
		if (trusted(event) && catalog && operation)
			return catalog.manage(operation);
		return { error: "Applications unavailable." };
	});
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
	async function changeDashboard(operation) {
		const session = core.current;
		if (
			stopping ||
			!session ||
			!(await session.ready) ||
			core.current !== session
		)
			return "failed";
		try {
			return await session.request(operation);
		} catch (error) {
			return error instanceof Disconnected ? "unknown" : "failed";
		}
	}
	ipcMain.handle("pilotChange", (event, request, accept) => {
		if (!trusted(event) || !valid(request) || typeof accept !== "boolean")
			return "failed";
		return changeDashboard({ op: "pilotChange", request, accept });
	});
	ipcMain.handle("summaries", (event, enabled) => {
		if (!trusted(event) || typeof enabled !== "boolean") return "failed";
		return changeDashboard({ op: "summaries", enabled });
	});
	ipcMain.handle("pauseWakes", (event, paused) => {
		if (!trusted(event) || typeof paused !== "boolean") return "failed";
		return changeDashboard({ op: "pauseWakes", paused });
	});
	ipcMain.handle("dashboardAction", (event, click) => {
		if (
			!trusted(event) ||
			stopping ||
			!decimal(click?.id) ||
			!valid(click.turn) ||
			!decimal(click.history) ||
			!["Done", "Undo"].includes(click.action)
		)
			return "failed";
		const { id, turn, history, action } = click;
		return changeDashboard({
			op: "dashboardAction",
			click: { id, turn, history, action },
		});
	});

	// The local bridge must outlive a lost Core receipt so it can still
	// report the provider session ID and distinguish a failed refresh.
	async function localConversation(operation) {
		const input = `${JSON.stringify({ id: 1, ...operation })}\n`;
		const { code, stdout } = await boundedJob(
			"rig-core",
			["bridge", join(directory, "pages.sqlite")],
			120000,
			input,
		).closed;
		if (code !== 0) throw new Error("Conversation interrupted");
		const reply = JSON.parse(stdout);
		if (reply.error) throw new Error("Conversation failed");
		return reply.value;
	}
	let conversation;
	async function ask(operation) {
		if (conversation) throw new Error("Conversation busy");
		if (process.env.RIG_INSTALL_TRIAL) throw new Error("Installation trial");
		conversation = machine.remote
			? transfer(operation)
			: localConversation(operation);
		try {
			return await conversation;
		} finally {
			conversation = undefined;
		}
	}

	function handle(channel, operation, present = (value) => value) {
		ipcMain.handle(channel, async (event, arg) => {
			if (stopping || !trusted(event)) throw new Error("Unavailable");
			const command = operation(arg, event.sender);
			if (channel === "conversation")
				return present(await ask(command), arg, event.sender);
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
	const drafts = machine.remote ? null : records(directory, "draft");
	ipcMain.handle("checkpoint", (event, id, draft) => {
		if (
			stopping ||
			!trusted(event) ||
			!validPage(id) ||
			(draft !== null && draft?.latest?.id !== id)
		)
			return false;
		try {
			if (machine.remote) {
				if (draft === null) machine.pending.drafts.delete(id);
				else machine.pending.drafts.set(id, draft);
			} else if (draft === null) drafts.remove(id);
			else drafts.write(id, draft);
			return true;
		} catch {
			return false;
		}
	});
	handle(
		"list",
		() => ({ op: "list" }),
		async (result) => {
			// Restore opening preferences before the first editor measurement.
			// A failed app read must never prevent Notes from opening.
			if (catalog && !catalog.read()) await catalog.initialize(result.apps);
			return {
				...result,
				layout: machine.remote
					? (machine.pending.layout ?? result.layout)
					: result.layout,
				drafts: machine.remote
					? [...machine.pending.drafts.values()]
					: fs.readdirSync(directory).flatMap((file) => {
							const found = /^\.draft-(\d+)\.json$/.exec(file);
							return found ? [drafts.read(found[1])] : [];
						}),
			};
		},
	);
	ipcMain.handle("note", async (event, owner, edit) => {
		if (!machine.remote || !trusted(event) || stopping || !valid(owner))
			throw Error("Invalid remote note");
		return (await core.acquire()).request({ op: "note", owner, edit });
	});
	handle("nodeDraft", ({ edit, request, text }) => {
		if (!valid(edit) || !valid(request) || typeof text !== "string")
			throw new Error("Invalid node draft");
		return { op: "nodeDraft", edit, request, text };
	});
	ipcMain.handle("remember", async (event, layout) => {
		if (stopping || !trusted(event)) throw Error("Unavailable");
		try {
			await (await core.acquire()).request({ op: "remember", layout });
			if (machine.remote) machine.pending.layout = undefined;
		} catch (error) {
			if (!machine.remote || !closing || !(error instanceof Disconnected))
				throw error;
			machine.pending.layout = layout;
		}
	});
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
	handle("organize", ({ action, rig, node, main, previous, locked, title }) => {
		const op = "organize";
		if (action === "create" && valid(rig) && validPage(node))
			return { op, action, rig, node };
		if (
			action === "move" &&
			valid(rig) &&
			(node === null || validPage(node)) &&
			(previous === null || validPage(previous)) &&
			typeof main === "boolean"
		)
			return { op, action, rig, node, previous, main };
		if (
			action === "choose" &&
			validPage(node) &&
			(rig === null || valid(rig)) &&
			(previous === null || valid(previous))
		)
			return { op, action, node, rig, previous };
		if (action === "lockNode" && validPage(node) && typeof locked === "boolean")
			return { op, action, node, locked };
		if (action === "lockChat" && valid(rig) && typeof locked === "boolean")
			return { op, action, rig, locked };
		if (
			action === "rename" &&
			valid(rig) &&
			typeof locked === "boolean" &&
			typeof title === "string" &&
			(previous === null || typeof previous === "string")
		)
			return { op, action, rig, title, previous, locked };
		throw Error("Invalid conversation or title change");
	});
	handle("workLink", ({ rig, node, previous, open }) => {
		if (
			!valid(rig) ||
			!validPage(node) ||
			(previous !== null && !validPage(previous)) ||
			typeof open !== "boolean"
		)
			throw new Error("Invalid working link");
		return { op: "workLink", rig, node, previous, open };
	});
	handle("nodeGit", ({ node, checkout, committed, file }) => {
		const path = (v) =>
			typeof v === "string" && v.length <= 4095 && !v.includes("\0");
		if (
			!validPage(node) ||
			!path(checkout) ||
			typeof committed !== "boolean" ||
			(file !== null && !path(file))
		)
			throw new Error("Invalid comparison");
		return { op: "nodeGit", request: { node, checkout, committed, file } };
	});
	ipcMain.handle("transferFile", async (event, node, path) => {
		if (
			!transfer ||
			!trusted(event) ||
			!validPage(node) ||
			closing ||
			stopping ||
			(path !== null && typeof path !== "string")
		)
			throw Error("Transfer unavailable");
		const send = (action) =>
			transfer({
				op: "nodeFiles",
				request: {
					node,
					expanded: [],
					selected: null,
					prepare: path === null,
					transfer: action,
				},
			});
		if (path === null) {
			const { canceled, filePaths } = await dialog.showOpenDialog(win, {
				properties: ["openFile"],
			});
			if (canceled || !filePaths.length || closing || stopping) return;
			const file = filePaths[0];
			const handle = await fs.promises.open(
				file,
				fs.constants.O_RDONLY |
					fs.constants.O_NONBLOCK |
					fs.constants.O_NOFOLLOW,
			);
			try {
				const meta = await handle.stat();
				if (!meta.isFile() || meta.size > 16 * 1024 * 1024)
					throw Error("Invalid file");
				const data = Buffer.alloc(meta.size);
				let offset = 0;
				while (offset < data.length) {
					const { bytesRead } = await handle.read(
						data,
						offset,
						data.length - offset,
						null,
					);
					if (!bytesRead) throw Error("File changed");
					offset += bytesRead;
				}
				if ((await handle.stat()).ctimeMs !== meta.ctimeMs)
					throw Error("File changed");
				await send({
					kind: "upload",
					name: basename(file),
					data: data.toString("base64"),
				});
			} finally {
				await handle.close();
			}
		} else {
			const { canceled, filePath } = await dialog.showSaveDialog(win, {
				defaultPath: basename(path),
			});
			if (canceled || !filePath || closing || stopping) return;
			const data = await send({ kind: "download", path });
			await fs.promises.writeFile(filePath, Buffer.from(data, "base64"), {
				mode: 0o600,
				flag: "wx",
				flush: true,
			});
		}
		return true;
	});
	handle("nodeFiles", ({ node, expanded, selected, prepare, known }) => {
		const path = (value) => typeof value === "string" && value.length <= 4095;
		if (
			!validPage(node) ||
			!Array.isArray(expanded) ||
			expanded.length > 32 ||
			!expanded.every(path) ||
			(selected !== null && !path(selected)) ||
			(known !== undefined &&
				(typeof known !== "string" || known.length > 128)) ||
			typeof prepare !== "boolean"
		)
			throw new Error("Invalid file request");
		return {
			op: "nodeFiles",
			request: { node, expanded, selected, prepare, known },
		};
	});
	handle("living", ({ node, after, append }) => {
		if (
			!validPage(node) ||
			!Number.isSafeInteger(after) ||
			after < 0 ||
			closing ||
			process.env.RIG_INSTALL_TRIAL
		)
			throw Error("Document unavailable");
		return { op: "living", node, after, append };
	});
	handle("pageHistory", (command) => ({ op: "pageHistory", command }));
	handle("save", ({ id, parent, title, body, revision }) => ({
		op: "save",
		page: { id, parent, title, body, revision },
	}));

	// Only main may supply a path or the frozen profile to the Rust child.
	const forms = new WeakMap();
	ipcMain.handle("models", async (event, provider, key) => {
		if (
			process.env.RIG_INSTALL_TRIAL ||
			stopping ||
			!trusted(event) ||
			!["codex", "claude"].includes(provider) ||
			(key != null && !valid(key))
		)
			throw new Error("Invalid catalog");
		const request = { action: "models", provider, key };
		const value = await (await core.acquire()).request({
			op: "conversation",
			page: null,
			request,
		});
		if (!Array.isArray(value?.models)) throw new Error("Catalog unavailable");
		return value;
	});
	handle(
		"conversation",
		(
			{ page, action, key, acknowledged, provider, text, choice, edit },
			sender,
		) => {
			if (page !== null && !validPage(page)) throw new Error("Missing page");
			let request;
			const { preview, inventory: snapshot } = forms.get(sender) ?? {};
			switch (action) {
				case "write":
					if (
						page === null ||
						!valid(key) ||
						typeof text !== "string" ||
						!Array.isArray(acknowledged) ||
						!acknowledged.every((id) => valid(id))
					)
						throw new Error("Invalid start");
					request = { action, key, text, acknowledged, choice, edit };
					break;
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
						choice,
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
				case "restart":
				case "check":
					if (typeof key !== "string") throw new Error("Missing conversation");
					request = { action, key };
					break;
				default:
					throw new Error("Unavailable");
			}
			forms.delete(sender);
			return { op: "conversation", page, request };
		},
		(result, { page }, sender) => {
			if (result.candidates) {
				forms.set(sender, {
					inventory: { page, root: result.root, candidates: result.candidates },
				});
				return { candidates: result.candidates };
			}
			if (!result.preview) return result;
			const { preview } = result;
			forms.set(sender, { preview });
			const { key, cwd, profile } = preview;
			return profile.provider === "codex"
				? { key, cwd, profile: profile.root }
				: { key, cwd, trustRoot: dirname(cwd), profile: profile.name };
		},
	);

	let closing = false;
	const handoff = state.attach(app, win, () => closing || stopping);
	const journal = createJournal({
		storage: machine.remote
			? async (operation) => (await core.acquire()).request(operation)
			: undefined,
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
			if (
				(machine.remote &&
					(channel === "journalNow" || channel === "journalSource")) ||
				!trusted(event) ||
				closing ||
				stopping
			)
				throw new Error("Journal unavailable");
			return journal[channel](id, to);
		});
	}
	let jobs = 0;
	ipcMain.handle("act", async (event, rig, request) => {
		if (process.env.RIG_INSTALL_TRIAL) return;
		if (!trusted(event) || stopping || !valid(rig) || !validAction(request))
			return;
		if (closing && !["read", "edit"].includes(request.kind)) return;
		const session = core.current;
		if (!session || !(await session.ready) || session !== core.current) return;
		try {
			return await session.request({ op: "act", rig, request });
		} catch {
			return;
		}
	});
	ipcMain.handle("talk", (event, rig, talk) => {
		if (
			!trusted(event) ||
			stopping ||
			closing ||
			!valid(rig) ||
			process.env.RIG_INSTALL_TRIAL
		)
			return;
		const id = (s) => typeof s === "string" && s.length > 0 && s.length <= 1024;
		if (
			talk?.kind === "background" ||
			(talk?.kind === "backgroundOutput" &&
				id(talk.item) &&
				(talk.turn === null || valid(talk.turn))) ||
			(talk?.kind === "stopBackground" &&
				valid(talk.thread) &&
				id(talk.item) &&
				id(talk.process)) ||
			talk?.kind === "transfers" ||
			(talk?.kind === "page" &&
				(talk.before === null || valid(talk.before)) &&
				(talk.after === undefined || (!talk.before && valid(talk.after))) &&
				(talk.around === undefined ||
					(!talk.before &&
						!talk.after &&
						valid(talk.around) &&
						(talk.item === undefined || id(talk.item)))) &&
				(talk.item == null || id(talk.item)) &&
				(talk.open === undefined ||
					(Array.isArray(talk.open) && talk.open.every(id)))) ||
			(talk?.kind === "receipts" &&
				Array.isArray(talk.clients) &&
				talk.clients.every(valid)) ||
			(talk?.kind === "detail" && valid(talk.turn) && id(talk.item)) ||
			(talk?.kind === "follow" &&
				valid(talk.view) &&
				(talk.turn === null || valid(talk.turn)))
		)
			return readWindow({ op: "talk", rig, talk });
	});
	ipcMain.handle("chat", async (event, action, id) => {
		if (
			!trusted(event) ||
			stopping ||
			closing ||
			jobs >= 4 ||
			!valid(id) ||
			action !== "usage"
		)
			return { error: "Request unavailable" };
		jobs++;
		try {
			return await (await core.acquire()).request({ op: "usage", rig: id });
		} catch {
			return {};
		} finally {
			jobs--;
		}
	});
	let registered;
	let acknowledge;
	async function stop(drained = false, failed = false) {
		if (stopping) return;
		stopping = true;
		core.pause();
		const [appResult] = await Promise.allSettled([
			apps?.close(),
			core.current?.stop(),
			conversation,
			journal.stop(),
		]);
		if (appResult.status === "rejected") {
			console.error("Could not stop local applications.", appResult.reason);
			failed = true;
			drained = false;
		}
		if (switching && !failed) {
			try {
				machine.select(switching);
				second?.destroy();
				for (const dispose of cleanup) dispose();
				openWindow(diagnostics);
				win.destroy();
				return;
			} catch (error) {
				console.error("Could not switch machines", error);
				app.exit(1);
				return;
			}
		}
		if (openFailed) diagnostics.fail("startup");
		else diagnostics.stop();
		if (drained) acknowledge?.("drained");
		second?.destroy();
		if (!win.isDestroyed()) win.destroy();
		for (const dispose of cleanup) dispose();
		if (failed) app.exit(1);
		else app.quit();
	}
	ipcMain.on("close-handler", (event) => {
		if (event.sender === contents && trusted(event)) registered = Symbol();
	});
	let openFailed = false;
	ipcMain.on("diagnostics:loaded", (event, ok) => {
		if (event.sender !== contents || !trusted(event) || stopping) return;
		openFailed = !ok;
		if (ok) diagnostics.ready();
	});
	contents.on("did-start-navigation", (details) => {
		if (details.isMainFrame && !details.isSameDocument) registered = undefined;
	});
	function veto(error) {
		switching = undefined;
		closing = false;
		core.resume();
		acknowledge?.("veto");
		acknowledge = undefined;
		apps?.cancelClose(error);
		catalog?.sync();
	}
	let draining = false;
	ipcMain.on("drained", (event, ok) => {
		if (event.sender !== contents || !draining || stopping || !trusted(event))
			return;
		draining = false;
		if (ok === true) void stop(true);
		else veto();
	});
	async function close(reply) {
		closing = true;
		acknowledge = reply;
		core.pause();
		try {
			await apps?.prepareClose();
			if (stopping) return;
			if (!registered) return void stop();
			draining = true;
			contents.send("close", Boolean(switching && machine.remote));
		} catch (error) {
			if (!stopping) veto(error);
		}
	}
	win.on("close", (event) => {
		event.preventDefault();
		if (!closing && !stopping) void close();
	});
	// Electron's default Linux SIGINT handler is gone after the first
	// interrupt, even when a failed save vetoes that close.
	if (process.platform === "linux") {
		const interrupt = () => {
			if (!win.isDestroyed()) win.close();
		};
		process.on("SIGINT", interrupt);
		cleanup.push(() => process.off("SIGINT", interrupt));
	}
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
		listen(cleanup, async (op, current, respond) => {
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

function validAction(r) {
	const words = (s) => typeof s === "string" && s.isWellFormed();
	const sendable = (s) =>
		words(s) && !!s.trim() && Buffer.byteLength(s) <= 65536;
	const revision = (v) =>
		valid(v?.request) && sendable(v.before) && words(v.text);
	const number = (v) => typeof v === "string" && /^\d+$/.test(v);
	const token = (v) => typeof v === "string" && !!v;
	switch (r?.kind) {
		case "configure":
			return words(r.model) && words(r.effort);
		case "read":
			return r.client === null || valid(r.client);
		case "edit":
			return (
				words(r.text) &&
				(r.replyTo == null || valid(r.replyTo)) &&
				(r.revision == null || revision(r.revision))
			);
		case "revise":
			return revision(r.revision) && sendable(r.revision.text);
		case "inspect":
			return number(r.change);
		case "send":
			return (
				valid(r.client) &&
				(r.replyTo == null || valid(r.replyTo)) &&
				sendable(r.text) &&
				["Now", "Later"].includes(r.mode)
			);
		case "receive":
			return valid(r.request) && typeof r.done === "boolean";
		case "promote":
			return valid(r.request) && valid(r.client) && sendable(r.text);
		case "wakeNow":
		case "unsend":
			return valid(r.request);
		case "continueGoal":
			return token(r.goal);
		case "stop":
			return valid(r.turn) && number(r.change);
		case "resume":
			return valid(r.turn) && number(r.change) && valid(r.client);
		case "retry":
			return number(r.change) && number(r.attempt) && valid(r.client);
		case "remove":
			return number(r.attempt) && token(r.queue);
		case "answer":
			return token(r.key) && ["accept", "decline"].includes(r.decision);
		default:
			return false;
	}
}

// Only the profile lock holder reaches here. Keep the socket private even
// for older profiles created with a permissive umask.
function listen(cleanup, dispatch) {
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
		cleanup.push(() => fs.closeSync(fd));
		const stat = fs.fstatSync(fd);
		if (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700)
			return unavailable();
		// Linux limits Unix socket paths to 107 bytes. Hold fd until the listener closes.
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
		cleanup.unshift(() => server.close());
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
