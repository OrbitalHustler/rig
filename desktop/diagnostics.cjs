const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { join } = require("node:path");

// One cursor per append-only file. Leave a partial line for the next read.
function tail(path, apply) {
	let offset = 0;
	return () => {
		const size = fs.statSync(path, { throwIfNoEntry: false })?.size ?? 0;
		if (size <= offset) return;
		const fd = fs.openSync(path, "r");
		try {
			const bytes = Buffer.alloc(Math.min(size - offset, 65536));
			while (offset < size) {
				const count = fs.readSync(
					fd,
					bytes,
					0,
					Math.min(bytes.length, size - offset),
					offset,
				);
				const end = bytes.lastIndexOf(10, count - 1) + 1;
				if (!end) break;
				for (const line of bytes.toString("utf8", 0, end).split("\n")) {
					if (!line) continue;
					let record;
					try {
						record = JSON.parse(line);
					} catch {
						// A later append separated a torn write.
						continue;
					}
					apply(record);
				}
				offset += end;
			}
		} finally {
			fs.closeSync(fd);
		}
	};
}

const reasons = new Set([
	"process",
	"startup",
	"renderer",
	"load",
	"service",
	"interrupted",
	"window",
]);

// Construct only after profile admission and acquisition of the desktop singleton.
module.exports = function diagnostics(
	profile,
	shell,
	release,
	warn = console.error,
) {
	const folder = join(profile, "logs");
	const path = join(folder, "desktop.log");
	const run = randomUUID();
	const incidents = new Map();
	const dismissed = new Set();
	const unconfirmed = new Set();
	let warning = false;
	let ended = false;
	let ready = false;
	let recordedReady = false;
	let published = false;

	function reader(component) {
		let active;
		function fail(id, time, reason) {
			if (dismissed.has(id)) return;
			const recovered = incidents.get(id)?.recovered ?? false;
			incidents.set(id, { id, component, time, reason, recovered });
		}
		return tail(join(folder, `${component}.log`), (record) => {
			const { time, event, reason, incident } = record;
			const id = `${component}:${record.run}`;
			switch (event) {
				case "start":
					if (active && active !== id) fail(active, time, "interrupted");
					active = id;
					break;
				case "ready":
					// A confirmed launch is complete even if the short-lived
					// launcher dies before recording its final stop.
					if (component === "launcher" && active === id) active = undefined;
					for (const item of incidents.values())
						if (item.component === component && item.id !== id)
							item.recovered = true;
					break;
				case "failed":
					if (reasons.has(reason)) fail(id, time, reason);
					if (active === id) active = undefined;
					break;
				case "stop":
					if (active === id) active = undefined;
					break;
				case "ack":
					if (unconfirmed.has(incident)) break;
					dismissed.add(incident);
					incidents.delete(incident);
					break;
			}
		});
	}
	const readers = ["desktop", "core", "launcher"].map(reader);

	function append(event, reason, incident) {
		try {
			fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
			const fd = fs.openSync(path, "a+", 0o600);
			try {
				if (event) {
					const size = fs.fstatSync(fd).size;
					const last = Buffer.alloc(1);
					if (size) fs.readSync(fd, last, 0, 1, size - 1);
					const prefix = size && last[0] !== 10 ? "\n" : "";
					const line = JSON.stringify({
						time: Date.now(),
						component: "desktop",
						event,
						run,
						reason,
						release:
							typeof release === "string" &&
							/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(release)
								? release
								: undefined,
						incident,
					});
					fs.writeFileSync(fd, `${prefix}${line}\n`);
				}
				fs.fsyncSync(fd);
				if (!published) {
					for (const directory of [folder, profile]) {
						const dir = fs.openSync(directory, "r");
						try {
							fs.fsyncSync(dir);
						} finally {
							fs.closeSync(dir);
						}
					}
					published = true;
				}
			} finally {
				fs.closeSync(fd);
			}
			return true;
		} catch {
			warning = true;
			return false;
		}
	}

	function finish(event, reason) {
		if (ended) return;
		ended = true;
		if (!append(event, reason))
			warn("Could not confirm the final desktop log entry.");
	}
	let started = append("start");
	return {
		ready() {
			if (ended || ready) return;
			ready = true;
			recordedReady = started && append("ready");
		},
		fail(reason) {
			finish("failed", reasons.has(reason) ? reason : "process");
		},
		stop() {
			finish("stop");
		},
		snapshot() {
			let unreadable = false;
			for (const read of readers) {
				try {
					read();
				} catch {
					unreadable = true;
				}
			}
			return {
				folder,
				warning: warning || unreadable,
				incidents: [...incidents.values()].sort((a, b) => b.time - a.time),
			};
		},
		dismiss(id) {
			if (!incidents.has(id)) return dismissed.has(id);
			if (!append("ack", undefined, id)) {
				unconfirmed.add(id);
				return false;
			}
			unconfirmed.delete(id);
			dismissed.add(id);
			incidents.delete(id);
			return true;
		},
		retry() {
			if (!ended && !started) started = append("start");
			if (!ended && started && ready && !recordedReady)
				recordedReady = append("ready");
			warning =
				(!ended && (!started || (ready && !recordedReady))) || !append();
			return !warning;
		},
		async openFolder() {
			try {
				return (await shell.openPath(folder)) === "";
			} catch {
				return false;
			}
		},
	};
};
