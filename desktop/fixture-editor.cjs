// Test-only Electron entry point. The singleton and browser session belong
// to the worker. Rig still drains and destroys the window on every close.
const { app, BrowserWindow, session } = require("electron");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const storage = join(process.env.HOME, "browser");
mkdirSync(storage);
app.setPath("sessionData", storage);
app.on("window-all-closed", () => {});
let windows;
app.on("browser-window-created", () => windows++);
function prepare() {
	windows = 0;
	const closed = Promise.withResolvers();
	globalThis.editorClosed = closed.promise;
	app.once("before-quit", (event) => {
		event.preventDefault();
		closed.resolve(
			(async () => {
				if (windows !== 1) throw Error("Use desktop() for multiple windows");
				if (BrowserWindow.getAllWindows().length)
					throw Error("Editor still open");
				await session.defaultSession.closeAllConnections();
				await session.defaultSession.clearData();
			})(),
		);
	});
}
prepare();
const start = require("./main.cjs");
globalThis.nextEditor = () => {
	prepare();
	start();
};
