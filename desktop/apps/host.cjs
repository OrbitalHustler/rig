const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const {
	BrowserWindow,
	dialog,
	ipcMain,
	session,
	WebContentsView,
} = require("electron");
const recovery = require("../recovery.cjs");
const { createGateway, hasPending } = require("./gateway.cjs");
const { directory } = require("./runtime-releases.cjs");
const { bounded } = require("./runtime-backend.cjs");
const { createRuntime } = require("./runtime.cjs");

const read = (path) => JSON.parse(readFileSync(path, "utf8"));

function createView(gateway, active, shortcut) {
	const isolated = session.fromPartition(randomUUID(), { cache: false });
	isolated.setPermissionRequestHandler((_wc, _permission, done) => done(false));
	isolated.setPermissionCheckHandler(() => false);
	isolated.on("will-download", (event) => event.preventDefault());
	isolated.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, done) => {
		if (new URL(url).origin !== gateway.origin) return done({ cancel: true });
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
		if (!active()) return event.preventDefault();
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

// Freeze input and read the submission in one Chromium task. Modal dialogs
// escape inherited inertness. Leave the app's own inert elements alone.
const pause = `(() => {
 for (const el of document.querySelectorAll('html, dialog[open]')) {
   if (!el.inert) { el.inert = true; el.setAttribute("data-rig-paused",""); }
 }
 const intent = window.rigPendingCommand;
 return {
  draft: !!document.querySelector('dialog[open]') ||
    (!intent && !!document.querySelector('[data-rig-dirty]')),
  intent
 };
})()`;
const resume = `for (const el of document.querySelectorAll('[data-rig-paused]')) {
 el.inert = false; el.removeAttribute("data-rig-paused");
}
document.dispatchEvent(new Event("visibilitychange"));`;

module.exports = function host({
	root,
	primary,
	trusted,
	snapshot,
	production = false,
}) {
	const owners = new Map();
	const attached = new Map();
	const bindings = new Map();
	let closing = false;
	let stopping = false;
	const allowed = (event) => !stopping && trusted(event);
	const current = (b) =>
		b &&
		bindings.get(b.sender) === b &&
		attached.get(b.instance.node) === b.instance;
	function update(b, message) {
		if (current(b)) b.sender.send("app:update", b.visit, message);
	}

	function register(entry) {
		let instance = owners.get(entry.id);
		if (!instance) {
			instance = {
				id: entry.id,
				node: entry.node,
				app: entry.app,
				pending: join(root, "pending", entry.id),
				unsaved: new Map(),
				releases: new Map(),
				guests: new Map(),
				tail: Promise.resolve(),
				idleMs: entry.idleMs,
			};
			owners.set(entry.id, instance);
		}
		for (const path of entry.bundles) {
			const version = production
				? basename(path)
				: read(join(path, "rig.json")).version;
			instance.releases.set(version, path);
		}
		return instance;
	}

	function attach(instance, entry) {
		instance.detached = false;
		instance.name = entry.name;
		instance.default = entry.default;
		instance.version = entry.version ?? instance.releases.keys().next().value;
		attached.set(entry.node, instance);
	}
	if (!production)
		for (const entry of read(join(root, "catalog.json")))
			attach(register(entry), entry);

	// One queue owns both window slots, including parked or unmounted edits.
	function enqueue(instance, operation) {
		const result = instance.tail.then(operation);
		instance.tail = result.catch(() => {});
		return result;
	}
	function schedule(instance, operation) {
		enqueue(instance, operation).catch((error) =>
			console.error("App operation failed", error),
		);
	}
	function place(b) {
		const guest = b.guest;
		if (!guest?.view) return;
		const visible = !!(
			current(b) &&
			b.rect &&
			guest.ready &&
			!guest.paused &&
			live(guest)
		);
		if (visible) guest.view.setBounds(b.rect);
		guest.view.setVisible(visible);
	}
	function live(guest) {
		const wc = guest.view?.webContents;
		return wc && !wc.isDestroyed() && !wc.isCrashed();
	}
	function hide(guest) {
		const b = guest.binding;
		if (!b) return;
		guest.binding = undefined;
		b.guest = undefined;
		guest.refuse?.();
		if (guest.view && !b.window.isDestroyed()) {
			guest.view.setVisible(false);
			b.window.contentView.removeChildView(guest.view);
		}
	}
	async function destroy(guest) {
		const { instance, slot, view } = guest;
		if (instance.guests.get(slot) !== guest) return;
		instance.guests.delete(slot);
		hide(guest);
		const wc = view?.webContents;
		let destroyed;
		if (wc && !wc.isDestroyed()) {
			wc.session.webRequest.onBeforeSendHeaders(null);
			wc.session.webRequest.onErrorOccurred(null);
			wc.session.webRequest.onCompleted(null);
			destroyed = bounded(
				once(wc, "destroyed"),
				3000,
				"App view did not close",
			);
			wc.close();
		}
		await Promise.all([destroyed, guest.gateway?.close()]);
	}
	async function inspect(guest) {
		guest.paused = true;
		guest.refuse?.();
		const writes = guest.gateway.pause();
		if (!live(guest) || !guest.ready) {
			await bounded(writes, 3000, "App requests did not drain");
			return false;
		}
		const [state] = await bounded(
			Promise.all([guest.view.webContents.executeJavaScript(pause), writes]),
			3000,
			"App handoff timed out",
		);
		guest.gateway.retain(state.intent);
		return state.draft;
	}
	async function activate(guest) {
		if (!guest.paused || !guest.binding || !live(guest) || closing) return;
		guest.gateway.resume();
		guest.paused = false;
		if (guest.ready)
			await bounded(
				guest.view.webContents.executeJavaScript(resume),
				3000,
				"View did not resume",
			);
		if (guest.binding) place(guest.binding);
	}

	function detach(sender) {
		const b = bindings.get(sender);
		if (!b) return;
		bindings.delete(sender);
		sender.off("destroyed", b.detach);
		sender.off("did-start-navigation", b.navigation);
		const guest = b.guest;
		if (!guest) return;
		hide(guest);
		guest.gateway?.pause();
		schedule(b.instance, async () => {
			if (b.instance.guests.get(b.slot) !== guest || guest.binding) return;
			// A failed inspection must leave the only live copy parked.
			if (!live(guest) || !(await inspect(guest))) await destroy(guest);
		});
	}

	async function runtime(instance, selection) {
		const version = selection?.version ?? instance.version;
		const bundle = instance.releases.get(version);
		if (!bundle) throw Error("App release is not approved");
		instance.runtime ??= await createRuntime({
			root,
			id: instance.id,
			bundle,
			idleMs: instance.idleMs,
			selection: production
				? { app: instance.app, previous: instance.version, ...selection }
				: undefined,
		});
		return instance.runtime;
	}

	async function mount(b) {
		if (!current(b) || b.guest || closing) return;
		const { instance, slot } = b;
		// The old binding survives a switch until its trusted window paints
		// the confirmed pin. Never mount a new executable under that binding.
		if (production && b.selection !== `${instance.id}@${instance.version}`)
			return;
		if (instance.runtime?.uncertain) {
			update(b, {
				error:
					"Version change unconfirmed. Restart Rig to check the selected version.",
				restart: true,
			});
			return;
		}
		const state = await snapshot();
		if (!current(b) || closing) return;
		if (!state?.tree.pages.some((p) => p.id === instance.node)) {
			update(b, { error: "Node unavailable. Reconnect to open the app." });
			return;
		}
		const parked = instance.guests.get(slot);
		if (parked && live(parked)) {
			try {
				if (parked.version !== instance.runtime.version)
					throw Error("Version unavailable");
				parked.binding = b;
				b.guest = parked;
				b.window.contentView.addChildView(parked.view);
				await activate(parked);
				update(b, { version: parked.version });
			} catch {
				hide(parked);
				parked.gateway.pause();
				parked.paused = true;
				update(b, { error: "Cannot resume app. Your edit is still open." });
			}
			return;
		}
		if (parked) await destroy(parked);
		const guest = { instance, slot, binding: b };
		instance.guests.set(slot, guest);
		b.guest = guest;
		const active = () => !guest.paused && current(guest.binding);
		function fail() {
			const visit = guest.binding;
			if (instance.guests.get(slot) !== guest) return;
			schedule(instance, async () => {
				if (instance.guests.get(slot) !== guest) return;
				if (live(guest) && guest.ready) {
					let draft = true;
					try {
						draft = await inspect(guest);
					} finally {
						if (draft) {
							await activate(guest);
							update(visit, {
								notice: "App unavailable. Finish your edit before retrying.",
							});
						}
					}
					if (draft) return;
				}
				await destroy(guest);
				update(visit, { error: "App unavailable" });
			});
		}
		async function children() {
			const visit = guest.binding;
			const state = await snapshot();
			if (
				!active() ||
				visit !== guest.binding ||
				!state?.tree.pages.some((p) => p.id === instance.node)
			)
				throw Error("Node unavailable");
			return state.tree.pages
				.filter((p) => p.parent === instance.node)
				.map(({ id, title }) => ({ id, title }));
		}
		async function open(id) {
			const visit = guest.binding;
			const rows = await children();
			if (
				!active() ||
				visit !== guest.binding ||
				!visit.rect ||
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
				visit.sender.focus();
				update(visit, { open: id, key });
			});
		}
		try {
			const owner = await runtime(instance);
			if (!active()) return await destroy(guest);
			await directory(root, instance.pending);
			guest.gateway = await createGateway({
				root: instance.pending,
				unsaved: instance.unsaved,
				onDurable: () => update(guest.binding, { notice: "" }),
				view: slot,
				runtime: owner,
				children,
				open,
			});
			if (!active()) return await destroy(guest);
			guest.version = owner.version;
			const view = createView(guest.gateway, active, (shortcut) => {
				guest.binding.sender.focus();
				update(guest.binding, { shortcut });
			});
			guest.view = view;
			b.window.contentView.addChildView(view);
			const wc = view.webContents;
			wc.session.webRequest.onErrorOccurred(({ resourceType }) => {
				if (resourceType === "script") fail();
			});
			wc.session.webRequest.onCompleted(({ resourceType, statusCode }) => {
				if (resourceType === "script" && statusCode >= 400) fail();
			});
			wc.once("render-process-gone", fail);
			wc.once("destroyed", fail);
			wc.loadURL(`${guest.gateway.origin}/`).then(() => {
				if (!current(guest.binding)) return;
				guest.ready = true;
				place(guest.binding);
				update(guest.binding, { version: guest.version });
				if (instance.unsaved.has(slot))
					update(guest.binding, {
						notice:
							"This edit is only in memory. Retry or discard before closing Rig.",
					});
			}, fail);
		} catch (error) {
			console.error("Cannot load app", error);
			await destroy(guest);
			update(b, { error: "App unavailable" });
		}
	}
	// In-memory only. The editor needs its final bounds before the first measure.
	ipcMain.on("app:lookup", (event, node) => {
		const i = allowed(event) && attached.get(node);
		event.returnValue = i
			? {
					name: i.name,
					work: i.default === "app",
					versions: [...i.releases.keys()],
				}
			: null;
	});
	ipcMain.on("app:mount", (event, node, visit, selection) => {
		if (!allowed(event) || typeof visit !== "string") return;
		const instance = attached.get(node);
		if (!instance) return;
		const sender = event.sender;
		detach(sender);
		const window = BrowserWindow.fromWebContents(sender);
		const b = {
			sender,
			window,
			instance,
			visit,
			selection,
			slot: window === primary ? "primary" : "secondary",
			detach: () => detach(sender),
			navigation: (details) => {
				if (details.isMainFrame && !details.isSameDocument) detach(sender);
			},
		};
		bindings.set(sender, b);
		sender.once("destroyed", b.detach);
		sender.on("did-start-navigation", b.navigation);
		schedule(instance, () => mount(b));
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
		if (b.rect && b.guest?.ready && !b.guest.paused && live(b.guest))
			b.guest.view.webContents.focus();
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
			b.guest?.answer?.(
				key,
				ok === true && !!b.rect && !closing && !b.guest.paused,
			)
		);
	});
	function blocked(instance, slot, reason) {
		const where = slot === "secondary" ? "second window" : "main window";
		return Object.assign(
			Error(
				`Resolve pending edits in both windows first. ${instance.name} on node #${instance.node}, ${where}. ${reason}`,
			),
			{ instance, slot },
		);
	}
	async function prepare(instance, quit) {
		const guests = [...instance.guests.values()];
		const checks = await Promise.allSettled(guests.map(inspect));
		for (const [i, result] of checks.entries()) {
			const { slot } = guests[i];
			if (result.status === "rejected")
				throw blocked(instance, slot, "Could not check for edits.");
			if (result.value) throw blocked(instance, slot, "There is an open edit.");
		}
		const [slot] = instance.unsaved.keys();
		if (slot)
			throw blocked(
				instance,
				slot,
				"Could not save locally. Quitting would lose this edit.",
			);
		if (!quit && hasPending(instance.pending))
			throw Error("Resolve pending edits in both windows first.");
	}
	async function restore(instance) {
		if (closing) return;
		// A stalled guest must not prevent another window from resuming.
		await Promise.allSettled([...instance.guests.values()].map(activate));
		for (const b of bindings.values())
			if (b.instance === instance && !b.guest)
				schedule(instance, () => mount(b));
	}
	async function applyChange(instance, change, entry) {
		const { kind, requestId, version } = change;
		if (kind === "default") {
			instance.default = entry.default;
			return;
		}
		const detachApp = kind === "detach";
		// A switch can already be durable while Core still shows the old
		// version. A command in the selected generation belongs to that new
		// version and must not cause the original request to be rejected.
		const owner = detachApp
			? null
			: await runtime(instance, {
					version,
					requestId,
					previous: entry.previous ?? instance.version,
				});
		if (owner?.uncertain)
			throw Object.assign(Error("Restart Rig before editing."), {
				uncertain: true,
			});
		if (requestId && owner?.requestId === requestId) {
			attach(instance, entry);
			return;
		}
		const affected = [...bindings.values()].filter(
			(b) => b.instance === instance,
		);
		try {
			await prepare(instance, false);
			for (const b of affected) update(b, { switching: true });
			await Promise.all([...instance.guests.values()].map(destroy));
			if (instance.unsaved.size || hasPending(instance.pending))
				throw Error("Resolve pending edits in both windows first.");
			if (detachApp) {
				const runtime = instance.runtime;
				instance.runtime = undefined;
				await runtime?.close();
				instance.detached = true;
				attached.delete(instance.node);
				for (const b of bindings.values())
					if (b.instance === instance) detach(b.sender);
				return;
			}
			if (owner.version !== version)
				await owner.switchTo(instance.releases.get(version), requestId);
			if (production) attach(instance, entry);
			else instance.version = version;
		} finally {
			await restore(instance);
		}
	}
	if (!production)
		on("switch", ({ instance }, version) => {
			if (
				closing ||
				!instance.releases.has(version) ||
				instance.switching ||
				!instance.runtime ||
				version === instance.runtime.version
			)
				return;
			instance.switching = true;
			schedule(instance, async () => {
				try {
					await applyChange(instance, { kind: "switch", version }, instance);
				} catch (error) {
					if (!instance.runtime?.uncertain) {
						const notice = error.message.startsWith("Resolve pending")
							? error.message
							: "Could not switch version.";
						for (const b of bindings.values())
							if (b.instance === instance) update(b, { notice });
					}
				} finally {
					instance.switching = false;
				}
			});
		});

	// The node can disappear while an editor is parked. Keep an explicit
	// discard path in the trusted shell, independent of renderer navigation.
	function explain(error) {
		const { instance, slot } = error;
		if (!instance) return;
		const parked = instance.guests.get(slot);
		const intent = instance.unsaved.get(slot);
		const hidden = !parked?.binding;
		const window =
			slot === "secondary"
				? BrowserWindow.getAllWindows().find((w) => w !== primary)
				: primary;
		const discard = hidden && (parked || intent);
		dialog
			.showMessageBox(window ?? primary, {
				type: "warning",
				message: "Rig stayed open",
				detail:
					error.message +
					" Return to the app to finish, retry or discard the edit.",
				buttons: discard ? ["Keep editing", "Discard edit"] : ["Keep editing"],
				cancelId: 0,
				defaultId: 0,
			})
			.then(({ response }) => {
				if (!discard || response !== 1 || closing) return;
				return enqueue(instance, async () => {
					if (
						closing ||
						parked !== instance.guests.get(slot) ||
						parked?.binding ||
						intent !== instance.unsaved.get(slot)
					)
						return;
					if (parked) await destroy(parked);
					if (intent) {
						recovery(instance.pending, "command").remove(slot);
						instance.unsaved.delete(slot);
					}
				});
			})
			.catch((error) => {
				console.error("Cannot discard app edit", error);
				dialog.showErrorBox(
					"Could not discard the edit",
					"The edit is still pending. Return to the app to retry.",
				);
			});
	}

	return {
		async reconcile(entries) {
			if (closing) return;
			for (const entry of entries) {
				const instance = register(entry);
				// A lost finish reply may still show the previous selection.
				if (
					!instance.detached &&
					(!instance.version || instance.version === entry.version)
				)
					attach(instance, entry);
			}
		},
		async apply(change, entry) {
			if (closing)
				throw Object.assign(Error("Rig is closing"), { uncertain: true });
			const instance = register(entry);
			await enqueue(instance, () => applyChange(instance, change, entry));
		},
		async prepareClose() {
			closing = true;
			const results = await Promise.allSettled(
				[...owners.values()].map((instance) =>
					enqueue(instance, () => prepare(instance, true)),
				),
			);
			const failed = results.find((result) => result.status === "rejected");
			if (failed) throw failed.reason;
		},
		cancelClose(error) {
			closing = false;
			for (const instance of owners.values())
				schedule(instance, () => restore(instance));
			if (error) explain(error);
		},
		async close() {
			closing = stopping = true;
			const results = await Promise.allSettled(
				[...owners.values()].map((instance) =>
					enqueue(instance, async () => {
						await Promise.all([...instance.guests.values()].map(destroy));
						await instance.runtime?.close();
					}),
				),
			);
			for (const result of results)
				if (result.status === "rejected") throw result.reason;
		},
	};
};
