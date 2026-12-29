const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { dirname, join } = require("node:path");
const recovery = require("../recovery.cjs");

async function sync(path) {
	const file = await fs.open(path, "r");
	try {
		await file.sync();
	} finally {
		await file.close();
	}
}

async function directory(root, path) {
	await fs.mkdir(path, { recursive: true, mode: 0o700 });
	// Persist the whole new path, including the catalog's own directory entry.
	for (let entry = path; ; entry = dirname(entry)) {
		await sync(dirname(entry));
		if (entry === root || entry === dirname(entry)) break;
	}
	return path;
}

async function syncTree(path) {
	for (const entry of await fs.readdir(path, { withFileTypes: true })) {
		const child = join(path, entry.name);
		if (entry.isDirectory()) await syncTree(child);
		else await sync(child);
	}
	await sync(path);
}

async function copy(source, destination) {
	await fs.cp(source, destination, {
		recursive: true,
		async filter(path) {
			const stat = await fs.lstat(path);
			if (stat.isDirectory() || stat.isFile()) return true;
			throw Error("Only files and directories can be installed");
		},
	});
}

async function manifest(bundle) {
	const config = JSON.parse(
		await fs.readFile(join(bundle, "rig.json"), "utf8"),
	);
	const { id, version, format, command } = config;
	const name = (s) =>
		typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(s);
	if (!name(id) || !name(version) || !Number.isSafeInteger(format))
		throw Error("Invalid app release");
	if (
		command != null &&
		(!Array.isArray(command) ||
			!command[0] ||
			!command.every((arg) => typeof arg === "string" && !arg.includes("\0")))
	)
		throw Error("Invalid app command");
	await fs.access(join(bundle, "frontend", "index.html"));
	return { id, version, format, command };
}

// flock operates on the open file description shared by main and its direct
// child. Even after main dies, no new owner can copy a still-live database.
async function lock(instance) {
	const handle = await fs.open(instance, "r");
	try {
		await new Promise((resolve, reject) => {
			const child = spawn("/usr/bin/flock", ["-w", "5", "3"], {
				stdio: ["ignore", "ignore", "ignore", handle.fd],
			});
			child.once("error", reject);
			child.once("exit", (code) =>
				code === 0 ? resolve() : reject(Error("App instance is busy")),
			);
		});
		return handle;
	} catch (error) {
		await handle.close();
		throw error;
	}
}

function unconfirmed(cause) {
	return Object.assign(
		Error("App selection uncertain. Restart Rig before editing.", { cause }),
		{ uncertain: true },
	);
}

async function openCatalog(root, id, source, selection) {
	const instance = join(root, "instances", id);
	let owner;
	const pins = recovery(instance, "active");
	const bundlePath = (pin) => join(root, "versions", pin.id, pin.version);
	let active;
	let uncertain = false;

	async function publish(source) {
		const config = await manifest(source);
		if (active && (config.id !== active.id || config.format !== active.format))
			throw Error("Incompatible app or data format");
		const bundle = bundlePath(config);
		// Production releases are installed by Core. Never import a directory
		// or overwrite an installed version while selecting it.
		if (selection) {
			if (source !== bundle || config.id !== selection.app)
				throw Error("App release does not match its registration");
			return { bundle, ...config };
		}
		const parent = await directory(root, dirname(bundle));
		// Two instances can publish the same immutable version concurrently.
		const stage = join(instance, "install");
		try {
			await copy(source, stage);
			await syncTree(stage);
			try {
				await fs.rename(stage, bundle);
			} catch (error) {
				if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
			}
			await sync(parent);
			const published = await manifest(bundle);
			if (published.format !== config.format)
				throw Error("Incompatible published data format");
			return { bundle, ...published };
		} finally {
			await fs.rm(stage, { recursive: true, force: true });
		}
	}

	async function select(release, requestId, check) {
		const { id, version } = release;
		const generation = `data-${randomUUID()}`;
		const data = join(instance, generation);
		const next = { ...release, data, requestId };
		try {
			if (active) await copy(active.data, data);
			else await fs.mkdir(data, { mode: 0o700 });
			if (check) await check(next);
			await syncTree(data);
			await owner.sync();
			pins.write(
				"pin",
				{ id, version, generation, ...(requestId && { requestId }) },
				() => {
					active = next;
					uncertain = true;
				},
			);
			uncertain = false;
		} catch (error) {
			if (uncertain) throw unconfirmed(error);
			await fs.rm(data, { recursive: true, force: true });
			throw error;
		}
	}

	// Until the pin can be read, an incoming request might have already
	// selected a generation before an earlier desktop lost its reply.
	let replay = !!selection?.requestId;
	try {
		await directory(root, instance);
		owner = await lock(instance);
		// Settle a rename interrupted before directory sync before deleting
		// anything or admitting a writer to either generation.
		await owner.sync();
		const pin = pins.read("pin");
		replay = replay && pin?.requestId === selection.requestId;
		if (selection) {
			if (!pin && (selection.previous || !selection.requestId))
				throw Error("Missing app selection. Cannot reset existing data.");
			const expected = replay ? selection.version : selection.previous;
			if (pin && (pin.id !== selection.app || pin.version !== expected))
				throw Error(
					"App selection does not match the approved catalog. Refresh before editing.",
				);
		}
		for (const name of await fs.readdir(instance)) {
			if (
				name === "install" ||
				name.startsWith("backend-") ||
				name.startsWith(".active-pin.json.") ||
				(name.startsWith("data-") && name !== pin?.generation)
			)
				await fs.rm(join(instance, name), { recursive: true, force: true });
		}
		if (pin) {
			const bundle = bundlePath(pin);
			const data = join(instance, pin.generation);
			await fs.access(data);
			active = {
				...(await manifest(bundle)),
				bundle,
				data,
				requestId: pin.requestId,
			};
		} else {
			await select(await publish(source), selection?.requestId);
		}
	} catch (error) {
		await owner?.close();
		if (replay) throw unconfirmed(error);
		throw error;
	}

	return {
		owner,
		get active() {
			return active;
		},
		get uncertain() {
			return uncertain;
		},
		async switchTo(source, requestId, check) {
			const release = await publish(source);
			if (release.version !== active.version)
				await select(release, requestId, check);
		},
	};
}

module.exports = { openCatalog, directory };
