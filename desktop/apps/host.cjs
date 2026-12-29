const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
	BrowserWindow,
	ipcMain,
	session,
	WebContentsView,
} = require("electron");
const { createGateway, hasPending } = require("./gateway.cjs");
const { directory } = require("./runtime-releases.cjs");
const { bounded } = require("./runtime-backend.cjs");
const { createRuntime } = require("./runtime.cjs");

const read = (path) => JSON.parse(readFileSync(path, "utf8"));

async function pauseInput(wc) {
	const pause = `(() => {
    if (document.querySelector('dialog[open], [data-rig-dirty]')) return false;
    document.documentElement.inert = true;
    return true;
 })()`;
	try {
		return await bounded(
			wc.executeJavaScript(pause),
			3000,
			"View did not pause",
		);
	} catch {
		return false;
	}
}

function createView(gateway, active, shortcut) {
	const isolated = session.fromPartition(randomUUID(), { cache: false });
	isolated.setPermissionRequestHandler((_wc, _permission, done) => done(false));
	isolated.setPermissionCheckHandler(() => false);
	isolated.on("will-download", (event) => event.preventDefault());
	isolated.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, done) => {
		if (!active() || new URL(url).origin !== gateway.origin)
			return done({ cancel: true });
		requestHeaders["X-Rig-View"] = gateway.secret;
		done({ requestHeaders });
	});
	const view = new WebContentsView({
		webPreferences: {
			session: isolated,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			devTools: false,
			disableDialogs: true,
		},
	});
	view.setVisible(false);
	const wc = view.webContents;
	wc.setWindowOpenHandler(() => ({ action: "deny" }));
	wc.on("will-frame-navigate", (event) => event.preventDefault());
	wc.on("will-redirect", (event) => event.preventDefault());
	wc.on("before-input-event", (event, input) => {
		const { key, code, alt, shift, control, isAutoRepeat, isComposing } = input;
		if (
			input.type !== "keyDown" ||
			isComposing ||
			input.meta ||
			(control && alt)
		)
			return;
		const reserved = control
			? (shift ? ["KeyN", "KeyD"] : ["KeyK", "KeyP", "KeyW"]).includes(code)
			: alt &&
				/^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Backquote|Digit[1-9]|Key[CVW])$/.test(
					code,
				);
		if (!reserved) return;
		event.preventDefault();
		if (active())
			shortcut({
				key,
				code,
				altKey: alt,
				shiftKey: shift,
				ctrlKey: control,
				repeat: isAutoRepeat,
			});
	});
	return view;
}

module.exports = function host({ root, primary, trusted, snapshot }) {
	const instances = new Map();
	for (const entry of read(join(root, "catalog.json"))) {
		const releases = new Map(
			entry.bundles.map((path) => [read(join(path, "rig.json")).version, path]),
		);
		instances.set(entry.node, {
			...entry,
			releases,
			pending: join(root, "pending", entry.id),
			unsaved: new Map(),
			tail: Promise.resolve(),
		});
	}
	const bindings = new Map();
	let stopping = false;
	const allowed = (event) => !stopping && trusted(event);
	const current = (b) => bindings.get(b.sender) === b;
	function update(b, message) {
		if (current(b)) b.sender.send("app:update", b.visit, message);
	}
	// A view key belongs to one window slot within this attachment, including
	// after restart. Serialize its replacement with all drains for that attachment.
	function enqueue(instance, operation) {
		instance.tail = instance.tail.then(operation).catch((error) => {
			console.error("App operation failed", error);
		});
	}
	function place(b) {
		if (!b.guest?.view) return;
		const { view, ready } = b.guest;
		if (b.rect && ready) view.setBounds(b.rect);
		view.setVisible(Boolean(b.rect && ready));
	}
	async function revoke(b) {
		const guest = b.guest;
		if (!guest) return;
		b.guest = undefined;
		guest.refuse?.();
		const closed = guest.gateway?.close();
		if (guest.view) {
			const wc = guest.view.webContents;
			if (!b.window.isDestroyed())
				b.window.contentView.removeChildView(guest.view);
			if (!wc.isDestroyed()) {
				wc.session.webRequest.onBeforeSendHeaders(null);
				wc.session.webRequest.onErrorOccurred(null);
				wc.session.webRequest.onCompleted(null);
				// Revoke network access immediately, but collect a submission still
				// queued in Chromium before destroying its only copy. Slot reuse waits
				// for this handoff via the attachment queue.
				try {
					if (guest.ready && !wc.isCrashed()) {
						const intent = await bounded(
							wc.executeJavaScript("window.rigPendingCommand"),
							2000,
							"App handoff timed out",
						);
						guest.gateway.retain(intent);
					}
				} catch (error) {
					if (!wc.isDestroyed() && !wc.isCrashed())
						console.error("App handoff failed", error);
				} finally {
					if (!wc.isDestroyed()) wc.close();
				}
			}
		}
		return closed;
	}
	function detach(sender) {
		const b = bindings.get(sender);
		if (!b) return;
		bindings.delete(sender);
		sender.off("destroyed", b.detach);
		sender.off("did-start-navigation", b.navigation);
		const closed = revoke(b);
		enqueue(b.instance, () => closed);
	}
	async function mount(b) {
		if (!current(b)) return;
		const instance = b.instance;
		if (instance.runtime?.uncertain) {
			update(b, {
				error:
					"Version change unconfirmed. Restart Rig to check the selected version.",
				restart: true,
			});
			return;
		}
		const guest = {};
		b.guest = guest;
		const active = () => b.guest === guest;
		function fail() {
			if (!active()) return;
			const closed = revoke(b);
			enqueue(instance, () => closed);
			update(b, { error: "App unavailable" });
		}
		async function children() {
			const state = await snapshot();
			if (!active() || !state?.tree.pages.some((p) => p.id === instance.node))
				throw new Error("Node unavailable");
			return state.tree.pages
				.filter((p) => p.parent === instance.node)
				.map(({ id, title }) => ({ id, title }));
		}
		async function open(id) {
			const rows = await children();
			if (
				!active() ||
				!b.rect ||
				guest.refuse ||
				!rows.some((p) => p.id === id)
			)
				return false;
			return new Promise((resolve) => {
				const key = randomUUID();
				const timer = setTimeout(() => guest.refuse(), 3000);
				guest.refuse = () => guest.answer(key, false);
				guest.answer = (token, ok) => {
					if (token !== key) return;
					clearTimeout(timer);
					guest.refuse = guest.answer = undefined;
					resolve(ok);
					return ok;
				};
				b.sender.focus();
				update(b, { open: id, key });
			});
		}
		try {
			instance.runtime ??= await createRuntime({
				root,
				id: instance.id,
				bundle: instance.bundles[0],
				idleMs: instance.idleMs,
			});
			if (!active()) return;
			await directory(root, instance.pending);
			const gateway = await createGateway({
				root: instance.pending,
				unsaved: instance.unsaved,
				view: b.slot,
				runtime: instance.runtime,
				children,
				open,
			});
			if (!active()) return await gateway.close();
			guest.gateway = gateway;
			const view = createView(gateway, active, (shortcut) => {
				b.sender.focus();
				update(b, { shortcut });
			});
			guest.view = view;
			b.window.contentView.addChildView(view);
			const wc = view.webContents;
			// A successful document load does not guarantee its module graph arrived.
			wc.session.webRequest.onErrorOccurred(({ resourceType }) => {
				if (resourceType === "script") fail();
			});
			wc.session.webRequest.onCompleted(({ resourceType, statusCode }) => {
				if (resourceType === "script" && statusCode >= 400) fail();
			});
			wc.once("render-process-gone", fail);
			wc.once("destroyed", fail);
			wc.loadURL(`${gateway.origin}/`).then(() => {
				if (!active()) return;
				guest.ready = true;
				place(b);
				update(b, { version: instance.runtime.version });
			}, fail);
		} catch (error) {
			console.error("Cannot load app", error);
			fail();
		}
	}

	// In-memory only. The editor needs its final bounds before the first measure.
	ipcMain.on("app:lookup", (event, node) => {
		const i = allowed(event) && instances.get(node);
		event.returnValue = i
			? {
					name: i.name,
					work: i.default === "app",
					versions: [...i.releases.keys()],
				}
			: null;
	});
	ipcMain.on("app:mount", (event, node, visit) => {
		if (!allowed(event) || typeof visit !== "string") return;
		const instance = instances.get(node);
		if (!instance) return;
		const sender = event.sender;
		detach(sender);
		const window = BrowserWindow.fromWebContents(sender);
		const b = {
			sender,
			window,
			instance,
			visit,
			slot: window === primary ? "primary" : "secondary",
			detach: () => detach(sender),
			navigation: (details) => {
				if (details.isMainFrame && !details.isSameDocument) detach(sender);
			},
		};
		bindings.set(sender, b);
		sender.once("destroyed", b.detach);
		sender.on("did-start-navigation", b.navigation);
		enqueue(instance, () => mount(b));
	});
	function on(action, handle) {
		ipcMain.on(`app:${action}`, (event, visit, ...args) => {
			const b = bindings.get(event.sender);
			if (allowed(event) && b && b.visit === visit) handle(b, ...args);
		});
	}
	on("unmount", (b) => detach(b.sender));
	on("bounds", (b, rect) => {
		if (
			rect &&
			!["x", "y", "width", "height"].every(
				(k) => Number.isSafeInteger(rect[k]) && rect[k] >= 0 && rect[k] < 65536,
			)
		)
			return;
		b.rect = rect;
		place(b);
	});
	on("focus", (b) => {
		if (b.rect && b.guest?.ready) b.guest.view.webContents.focus();
	});
	// A delayed renderer message can outlive the originating guest even
	// when its node and visit survive a release switch. Claim the request
	// synchronously at the point of navigation, after the renderer checks
	// its workspace. A timeout, detach or replacement retires the claim.
	ipcMain.on("app:claim", (event, visit, key, ok) => {
		const b = bindings.get(event.sender);
		event.returnValue = !!(
			allowed(event) &&
			b &&
			b.visit === visit &&
			b.guest?.answer?.(key, ok === true && !!b.rect)
		);
	});
	on("switch", ({ instance }, version) => {
		const bundle = instance.releases.get(version);
		if (
			!bundle ||
			instance.switching ||
			!instance.runtime ||
			version === instance.runtime.version
		)
			return;
		instance.switching = true;
		enqueue(instance, async () => {
			const affected = [...bindings.values()].filter(
				(b) => b.instance === instance,
			);
			const guests = affected.flatMap((b) =>
				b.guest?.ready ? [b.guest.view.webContents] : [],
			);
			const unresolved = () =>
				instance.unsaved.size || hasPending(instance.pending);
			let replaced = false;
			const notice = (text) => {
				for (const b of affected) update(b, { notice: text });
			};
			try {
				// A POST may still be in Chromium, or an editor may have unsent text.
				// Check and pause user input in the same renderer task in every view.
				const clean = await Promise.all(guests.map(pauseInput));
				if (
					affected.some((b) => b.guest && !b.guest.ready) ||
					!clean.every((value) => value === true) ||
					unresolved()
				) {
					notice("Resolve pending edits in both windows first.");
					return;
				}
				replaced = true;
				await Promise.all(
					affected.map((b) => {
						update(b, { switching: true });
						return revoke(b);
					}),
				);
				if (unresolved())
					notice("Resolve pending edits in both windows first.");
				else await instance.runtime.switchTo(bundle);
			} catch (error) {
				console.error("Cannot switch app version", error);
				if (!instance.runtime.uncertain) notice("Could not switch version.");
			} finally {
				instance.switching = false;
				if (replaced) {
					for (const b of affected) await mount(b);
				} else {
					for (const wc of guests)
						if (!wc.isDestroyed())
							wc.executeJavaScript(
								"document.documentElement.inert=false",
							).catch(() => {});
				}
			}
		});
	});
	return {
		async close() {
			stopping = true;
			for (const sender of bindings.keys()) detach(sender);
			const results = await Promise.allSettled(
				[...instances.values()].map(async (i) => {
					await i.tail;
					await i.runtime?.close();
				}),
			);
			for (const result of results) {
				if (result.status === "rejected") throw result.reason;
			}
		},
	};
};
