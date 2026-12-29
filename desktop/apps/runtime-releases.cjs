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
		command !== undefined &&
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

async function openCatalog(root, id, source) {
	const instance = await directory(root, join(root, "instances", id));
	const owner = await lock(instance);
	const pins = recovery(instance, "active");
	const bundlePath = (pin) => join(root, "versions", pin.id, pin.version);
	let active;
	let uncertain = false;

	async function publish(source) {
		const config = await manifest(source);
		if (active && (config.id !== active.id || config.format !== active.format))
			throw Error("Incompatible app or data format");
		const bundle = bundlePath(config);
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

	async function select(release, check) {
		const { id, version } = release;
		const generation = `data-${randomUUID()}`;
		const data = join(instance, generation);
		const next = { ...release, data };
		try {
			if (active) await copy(active.data, data);
			else await fs.mkdir(data, { mode: 0o700 });
			if (check) await check(next);
			await syncTree(data);
			await owner.sync();
			pins.write("pin", { id, version, generation }, () => {
				active = next;
				uncertain = true;
			});
			uncertain = false;
		} catch (error) {
			if (uncertain)
				throw Error("App selection uncertain. Reopen before editing.", {
					cause: error,
				});
			await fs.rm(data, { recursive: true, force: true });
			throw error;
		}
	}

	try {
		// Settle a rename interrupted before directory sync before deleting
		// anything or admitting a writer to either generation.
		await owner.sync();
		const pin = pins.read("pin");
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
			active = {
				...(await manifest(bundle)),
				bundle,
				data: join(instance, pin.generation),
			};
		} else await select(await publish(source));
	} catch (error) {
		await owner.close();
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
		async switchTo(source, check) {
			const release = await publish(source);
			if (release.version !== active.version) await select(release, check);
		},
	};
}

module.exports = { openCatalog, directory };
