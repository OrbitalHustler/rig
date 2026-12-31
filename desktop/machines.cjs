const { spawn } = require("node:child_process");
const fs = require("node:fs");
const { join } = require("node:path");
const { relay } = require("./core.cjs");
const records = require("./recovery.cjs");
const home = join(process.env.HOME, ".config/rig/machines");
const local = "Local";
// Window switches replace the renderer. Only this process retains unconfirmed
// remote input across those switches, isolated by verified profile identity.
const pending = new Map();
const valid = (name) =>
	typeof name === "string" &&
	/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(name) &&
	name.toLowerCase() !== "local";
const registry = records(home, "ssh");
function list() {
	if (!fs.existsSync(home)) return [];
	return fs
		.readdirSync(home)
		.flatMap((file) => {
			const name = /^\.ssh-(.+)\.json$/.exec(file)?.[1];
			return valid(name) ? [name] : [];
		})
		.sort();
}
function start(name, id, ...handlers) {
	if (!valid(name)) throw Error("Invalid SSH alias");
	const child = spawn(
		join(__dirname, "../target/debug/rig"),
		["machine", "connect", name],
		{ stdio: ["pipe", "pipe", "ignore"] },
	);
	return relay(child, id, ...handlers);
}
function workspace(directory) {
	const selection = records(directory, "desktop");
	const enabled =
		!process.env.RIG_INSTALL_TRIAL && !process.env.RIG_APP_HEALTH_CHECK;
	const names = enabled ? list() : [];
	const active = names.length ? (selection.read("machine") ?? local) : local;
	const remote = active !== local;
	const choices = [local, ...names];
	if (!choices.includes(active)) throw Error("Unknown Rig machine");
	const identity = remote ? registry.read(active) : null;
	if (
		remote &&
		(typeof identity !== "string" || !/^[0-9a-f-]{36}$/.test(identity))
	)
		throw Error("Missing Rig identity");
	if (remote && !pending.has(identity))
		pending.set(identity, { drafts: new Map(), layout: undefined });
	return {
		active,
		choices,
		watch(notify) {
			if (!enabled) return () => {};
			function refresh() {
				const next = list();
				if (remote && !next.includes(active)) next.push(active);
				choices.splice(1, choices.length - 1, ...next);
				notify();
			}
			fs.watchFile(home, { persistent: false, interval: 750 }, refresh);
			return () => fs.unwatchFile(home, refresh);
		},
		remote,
		pending: pending.get(identity),
		partition: remote ? `rig-${identity}` : undefined,
		launch: remote
			? (_, ...handlers) => start(active, identity, ...handlers)
			: undefined,
		select(name) {
			if (!choices.includes(name)) throw Error("Unknown Rig machine");
			selection.write("machine", name);
		},
	};
}
module.exports = workspace;
