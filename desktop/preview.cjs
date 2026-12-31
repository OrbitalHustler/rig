const { randomUUID } = require("node:crypto");
const { constants } = require("node:fs");
const { open, realpath, stat, writeFile } = require("node:fs/promises");
const {
	dirname,
	resolve,
	extname,
	basename,
	isAbsolute,
} = require("node:path");
const { pathToFileURL } = require("node:url");
const { protocol, shell, dialog } = require("electron");

protocol.registerSchemesAsPrivileged([
	{ scheme: "rig-preview", privileges: { standard: true, secure: true } },
]);
const images = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".avif": "image/avif",
};
const types = {
	...images,
	".html": "text/html",
	".htm": "text/html",
	".css": "text/css",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".svg": "image/svg+xml",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".json": "application/json",
};
const extension = (file) => extname(file).toLowerCase();
async function read(file) {
	const handle = await open(
		file,
		constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
	);
	try {
		const info = await handle.stat();
		if (
			!info.isFile() ||
			info.size > 32 * 1024 * 1024 ||
			(await realpath(`/proc/self/fd/${handle.fd}`)) !== file
		)
			throw Error("Invalid preview");
		return await handle.readFile();
	} finally {
		await handle.close();
	}
}
const policy =
	"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'";
function guard(contents) {
	contents.on("did-frame-finish-load", (_, main, pid, fid) => {
		if (main) return;
		const frame = require("electron").webFrameMain.fromId(pid, fid);
		if (
			frame?.url.startsWith("rig-preview:") &&
			frame.url !== "rig-preview://document/"
		)
			void frame
				.executeJavaScript(
					`addEventListener("mouseup", e=>{if(e.isTrusted&&(e.button===3||e.button===4)){e.preventDefault();parent.postMessage(e.button===3?"back":"forward","*")}},true)`,
				)
				.catch(() => {});
	});
	contents.on("will-frame-navigate", (event) => {
		if (
			!event.isMainFrame &&
			(event.initiator?.url.startsWith("rig-preview:") ||
				(!event.url.startsWith("rig-preview:") && event.url !== "about:srcdoc"))
		)
			event.preventDefault();
	});
}
// A fixed document, never a filesystem or network proxy. Its opaque origin
// cannot share the editor's storage. Keep demo state only until the frame closes.
function nodeDocument() {
	return new Response(
		`<!doctype html><script>
 addEventListener("message", event => {
   if (event.source !== parent || typeof event.data !== "string") return;
   Object.defineProperty(window, "localStorage", {value: Object.create(null)});
   document.open();
   document.write(event.data);
   document.close();
 }, {once:true});
 </script>`,
		{
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Content-Security-Policy":
					"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'",
				"Cache-Control": "no-store",
			},
		},
	);
}
function install(directory, trusted, ipcMain, sessionProtocol, transfer) {
	const asset = (path, content) =>
		transfer({ op: "previewFile", path, content });
	const bytes = async (file) =>
		transfer
			? Buffer.from((await asset(file, true)).data, "base64")
			: read(file);
	// A fresh origin per mount only serves web assets below the chosen file's folder.
	const roots = new Map();
	sessionProtocol.handle("rig-preview", async (request) => {
		try {
			if (request.url === "rig-preview://document/") return nodeDocument();
			const url = new URL(request.url);
			const root = roots.get(url.hostname);
			if (!root || request.method !== "GET") throw Error();
			const file = resolve(root, `.${decodeURIComponent(url.pathname)}`);
			const mime = types[extension(file)];
			if (!mime || !file.startsWith(`${root}/`)) throw Error();
			return new Response(await bytes(file), {
				headers: {
					"Content-Type": mime,
					"Content-Security-Policy": policy,
					"Cache-Control": "no-store",
					"X-Content-Type-Options": "nosniff",
				},
			});
		} catch {
			return new Response("Preview unavailable", { status: 404 });
		}
	});
	ipcMain.handle("preview", async (event, op, value, cwd) => {
		if (!trusted(event) || typeof value !== "string") return;
		try {
			if (op === "external") {
				const url = new URL(value);
				if (["http:", "https:"].includes(url.protocol))
					await shell.openExternal(url.href);
				return;
			}
			if (op === "release") {
				roots.delete(value);
				return;
			}
			if (!isAbsolute(cwd)) return;
			const file = resolve(cwd, value);
			if (
				!transfer &&
				![
					resolve(cwd),
					resolve(directory, "nodes"),
					resolve(directory, "conversations"),
				].some((root) => file.startsWith(`${root}/`))
			)
				return;
			const mime = types[extension(file)];
			if (!mime || (op === "image" && !images[extension(file)])) return;
			let version;
			if (transfer) {
				if (op === "browser") return;
				if (op === "reveal") {
					const { canceled, filePath } = await dialog.showSaveDialog({
						defaultPath: basename(file),
					});
					if (!canceled && filePath)
						await writeFile(filePath, await bytes(file), {
							flag: "wx",
							mode: 0o600,
						});
					return;
				}
				version = (await asset(file, false)).version;
			} else {
				const info = await stat(file);
				if (!info.isFile() || (await realpath(file)) !== file) return;
				// An editor can replace the entire file without changing its mtime.
				version = `${info.ino}:${info.ctimeMs}:${info.mtimeMs}:${info.size}`;
			}
			if (op === "image")
				return {
					version,
					src: `data:${mime};base64,${(await bytes(file)).toString("base64")}`,
				};
			if (op === "version") return { version };
			if (op === "browser" && mime === "text/html") {
				await shell.openExternal(pathToFileURL(file).href);
				return;
			}
			if (op === "reveal") {
				shell.showItemInFolder(file);
				return;
			}
			if (op === "resolve" && (mime === "text/html" || images[extension(file)]))
				return { file };
			if (op === "mount" && mime === "text/html") {
				const token = randomUUID();
				roots.set(token, dirname(file));
				return {
					token,
					src: `rig-preview://${token}/${encodeURIComponent(basename(file))}`,
					version,
				};
			}
		} catch {
			return;
		}
	});
	return () => sessionProtocol.unhandle("rig-preview");
}
module.exports = { install, guard };
