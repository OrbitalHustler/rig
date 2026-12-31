const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const screenshotId = /^[a-f0-9]{96}$/;
const week = 7 * 86400000;
module.exports = function screenshots(profile, nativeImage, transfer) {
	const root = join(profile, "screenshots");
	function file(id) {
		if (typeof id !== "string" || !screenshotId.test(id))
			throw Error("Invalid screenshot");
		return join(root, `${id}.png`);
	}
	async function save(bytes) {
		if (!(bytes instanceof Uint8Array) || bytes.length > 8 * 1024 * 1024)
			throw Error("Image too large");
		const image = nativeImage.createFromBuffer(Buffer.from(bytes));
		if (image.isEmpty()) throw Error("Invalid image");
		const png = image.toPNG();
		if (png.length > 8 * 1024 * 1024) throw Error("Image too large");
		const id =
			randomUUID().replaceAll("-", "") +
			createHash("sha256").update(png).digest("hex");
		if (transfer) {
			await transfer({
				op: "screenshot",
				key: id,
				png: png.toString("base64"),
			});
			return id;
		}
		await fs.mkdir(root, { recursive: true, mode: 0o700 });
		await fs.writeFile(file(id), png, {
			flag: "wx",
			mode: 0o600,
			flush: true,
		});
		return id;
	}
	async function read(id) {
		const path = file(id);
		return transfer
			? Buffer.from(await transfer({ op: "screenshot", key: id }), "base64")
			: fs.readFile(path);
	}
	async function preview(id) {
		const image = nativeImage.createFromBuffer(await read(id));
		if (image.isEmpty()) throw Error("Unreadable screenshot");
		const { width, height } = image.getSize();
		return image
			.resize(width > height ? { width: 160 } : { height: 160 })
			.toDataURL();
	}
	async function original(id) {
		return new Blob([await read(id)], { type: "image/png" });
	}
	async function clean(now = Date.now()) {
		const names = await fs.readdir(root).catch((e) => {
			if (e.code === "ENOENT") return [];
			throw e;
		});
		if (!names.length) return;
		// Take one consistent snapshot. A failed read must leave every file alone.
		const db = new DatabaseSync(join(profile, "pages.sqlite"), {
			readOnly: true,
		});
		const pinned = new Set();
		const delivered = new Set();
		try {
			for (const { words, sent } of db
				.prepare(`
				SELECT text AS words,0 AS sent FROM draft UNION ALL SELECT revision,0 FROM draft
				UNION ALL SELECT text,0 FROM node_draft
				UNION ALL SELECT words,0 FROM mail_waiting WHERE personal
				UNION ALL SELECT request,evidence='read' FROM attempt WHERE evidence IN ('pending','queued','read') AND instr(request,'[Screenshot ')>0
				AND removal IS NOT 'deleted'
			`)
				.iterate()) {
				for (const m of words?.matchAll(/\[Screenshot ([a-f0-9]{96})\]/g) ?? [])
					(sent ? delivered : pinned).add(m[1]);
			}
		} finally {
			db.close();
		}
		for (const name of names) {
			if (!name.endsWith(".png") || !screenshotId.test(name.slice(0, -4)))
				continue;
			const path = join(root, name);
			const age = now - (await fs.stat(path)).mtimeMs;
			if (pinned.has(name.slice(0, -4))) {
				if (age >= 86400000)
					await fs.utimes(path, new Date(now), new Date(now));
			} else if (delivered.has(name.slice(0, -4)) || age >= week)
				await fs.unlink(path);
		}
	}
	return { save, preview, original, clean };
};
