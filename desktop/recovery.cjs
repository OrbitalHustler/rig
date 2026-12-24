const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

// Main owns the desktop singleton. Only a renamed record can be recovered.
module.exports = function recovery(root, prefix) {
	function file(id) {
		return join(root, `.${prefix}-${id}.json`);
	}
	function sync() {
		const fd = fs.openSync(root, "r");
		try {
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
	}
	function read(path) {
		const stat = fs.lstatSync(path, { throwIfNoEntry: false });
		if (!stat) return null;
		if ((stat.mode & 0o7777) !== 0o600)
			throw new Error("Recovery copy is not private");
		return JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path)),
		);
	}
	return {
		read: (id) => read(file(id)),
		write(id, record, renamed) {
			const path = file(id);
			const temp = `${path}.${randomUUID()}`;
			const fd = fs.openSync(temp, "wx", 0o600);
			try {
				try {
					fs.writeFileSync(fd, JSON.stringify(record));
					fs.fsyncSync(fd);
				} finally {
					fs.closeSync(fd);
				}
				if (!isDeepStrictEqual(read(temp), record))
					throw new Error("Unverified recovery copy");
				fs.renameSync(temp, path);
			} catch (error) {
				fs.unlinkSync(temp);
				throw error;
			}
			renamed?.();
			sync();
		},
		remove(id) {
			try {
				fs.unlinkSync(file(id));
			} catch (error) {
				if (error.code !== "ENOENT") throw error;
			}
			// A previous removal may have succeeded before sync failed.
			sync();
		},
	};
};
