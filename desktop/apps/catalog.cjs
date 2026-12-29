const { randomUUID } = require("node:crypto");
const { join } = require("node:path");

// Core orders management decisions. Only the desktop can quiesce Chromium
// views and switch a worker. Keep the decision pending across lost replies.
module.exports = function catalog({
	directory,
	request,
	start,
	changed,
	closing,
}) {
	let host, current, root, refresh;
	let tail = Promise.resolve();
	const uncertain = new Set();
	const decisions = new Map();
	const first = Promise.withResolvers();

	function serialize(work) {
		const next = tail.then(work);
		tail = next.catch(() => {});
		return next;
	}

	function publish(data) {
		const suspended = data.pending
			.filter((p) => decisions.has(p.requestId) || uncertain.has(p.requestId))
			.map((p) => p.node);
		const value = suspended.length
			? {
					...data,
					suspended,
					error: uncertain.size
						? "App selection uncertain. Restart Rig before editing."
						: "Could not confirm the app change. Waiting for Core. Notes remain available.",
				}
			: data;
		if (JSON.stringify(current) === JSON.stringify(value)) return;
		current = value;
		first.resolve();
		changed();
	}

	function entry(record, releases) {
		const approved = releases.filter((r) => r.id === record.app && r.approved);
		const active = approved.find((r) => r.version === record.version);
		if (!active) return;
		return {
			id: record.id,
			node: record.node,
			name: active.name,
			app: record.app,
			version: record.version,
			default: record.default,
			bundles: approved.map((r) => join(root, "versions", r.id, r.version)),
		};
	}

	async function load(initial) {
		const data = initial ?? (await request({ op: "app", action: "list" }));
		const path = join(directory, "apps", data.generation);
		if (root && path !== root)
			throw Error("Application profile changed. Restart Rig.");
		root = path;
		host ??= start(root);
		const attached = data.instances
			.filter((i) => i.attached)
			.map((i) => entry(i, data.releases));
		if (attached.some((i) => !i))
			throw Error("An attached release is not approved.");
		await host.reconcile(attached);
		return data;
	}

	async function processPending(own, initial) {
		let failure;
		let data = await load(initial);
		// A lost finish response must retry only the acknowledgement.
		for (const id of decisions.keys()) {
			if (!data.pending.some((p) => p.requestId === id)) decisions.delete(id);
		}
		publish(data);
		for (const change of data.pending) {
			const { requestId } = change;
			if (closing() || uncertain.has(requestId)) continue;
			const target = entry(change, data.releases);
			if (!target) continue;
			target.previous = data.instances.find((i) => i.id === change.id)?.version;
			let error = decisions.get(requestId);
			if (!decisions.has(requestId))
				try {
					await host.apply(change, target);
				} catch (e) {
					if (e.uncertain) {
						uncertain.add(requestId);
						publish(data);
						continue;
					}
					error = e.message || "Could not apply the app change.";
					if (own === requestId || own === "approve") failure = error;
				}
			decisions.set(requestId, error);
			try {
				await request({ op: "app", action: "finish", requestId, error });
				data = await load();
				decisions.delete(requestId);
			} catch {
				// Keep the old catalog and the exact decision until Core confirms
				// both the receipt and the selected version. Other nodes can settle.
				failure = "Could not confirm the app change. Check the current status.";
				if (own) sync();
			}
			publish(data);
		}
		failure ??= current.error;
		return failure ? { error: failure } : {};
	}

	function sync(initial) {
		if (closing()) return;
		// Coalesce page edits, but never drop an invalidation that arrives
		// after the read has begun.
		refresh ??= serialize(async () => {
			refresh = undefined;
			if (closing()) return;
			try {
				await processPending(undefined, host ? undefined : initial);
			} catch (error) {
				if (!closing()) console.error("Cannot synchronize applications", error);
			}
		});
		return refresh;
	}

	function manage(operation) {
		return serialize(async () => {
			if (closing() || !current) return { error: "Applications unavailable." };
			const { action, app, version, kind, node, revision } = operation;
			// Invalid wire types would close the shared window connection.
			if (
				(action === "approve" || action === "request") &&
				!current.releases.some((r) => r.id === app && r.version === version)
			)
				return { error: "Choose an installed release." };
			let command;
			switch (action) {
				case "approve":
					command = { action, app, version };
					break;
				case "request":
					if (
						!["attach", "detach", "default", "switch"].includes(kind) ||
						!Number.isSafeInteger(node) ||
						node <= 0 ||
						!Number.isSafeInteger(revision) ||
						revision < 0 ||
						!["app", "notes"].includes(operation.default)
					)
						return { error: "Invalid app change." };
					command = {
						action,
						requestId: randomUUID(),
						kind,
						node,
						app,
						version,
						revision,
						default: operation.default,
					};
					break;
				case "reject": {
					// The displayed catalog may predate an approval whose reply was lost.
					let fresh;
					try {
						fresh = await request({ op: "app", action: "list" });
					} catch {
						return { error: "Could not verify the pending request." };
					}
					const pending = fresh.pending.find(
						(p) => p.requestId === operation.requestId,
					);
					if (!pending || entry(pending, fresh.releases))
						return { error: "Request already handled." };
					command = {
						action: "finish",
						requestId: pending.requestId,
						error: "Release declined.",
					};
					break;
				}
				default:
					return { error: "Unknown app action." };
			}
			try {
				await request({ op: "app", ...command });
				return await processPending(command.requestId ?? action);
			} catch {
				sync();
				return {
					error: "Could not confirm change. Check the current app status.",
				};
			}
		});
	}
	// Never hold the editor and the launcher's health probe behind a
	// worker startup. Only restore the committed opening preferences here.
	function initialize(initial) {
		return Promise.race([first.promise, sync(initial)]);
	}
	return { initialize, sync, manage, read: () => current ?? null };
};
