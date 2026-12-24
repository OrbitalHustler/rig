const fs = require("node:fs");
const { join } = require("node:path");

function optionsFor(screen, bounds) {
	const { workArea } = bounds
		? screen.getDisplayMatching(bounds)
		: screen.getPrimaryDisplay();
	// Headless Chromium reports a 1x1 placeholder until a display exists.
	if (workArea.width <= 1 || workArea.height <= 1)
		return {
			width: bounds?.width ?? 1120,
			height: bounds?.height ?? 760,
			minWidth: 560,
			minHeight: 360,
		};
	const minWidth = Math.min(560, workArea.width);
	const minHeight = Math.min(360, workArea.height);
	const width = Math.max(
		minWidth,
		Math.min(bounds?.width ?? 1120, workArea.width),
	);
	const height = Math.max(
		minHeight,
		Math.min(bounds?.height ?? 760, workArea.height),
	);
	const options = { width, height, minWidth, minHeight };
	if (bounds) {
		options.x = Math.max(
			workArea.x,
			Math.min(bounds.x, workArea.x + workArea.width - width),
		);
		options.y = Math.max(
			workArea.y,
			Math.min(bounds.y, workArea.y + workArea.height - height),
		);
	}
	return options;
}

// One writer under the desktop singleton. Only the renamed file is a preference.
module.exports = function windowState(directory, screen, second = false) {
	const file = join(directory, second ? "window-second.json" : "window.json");
	let saved;
	try {
		saved = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (error) {
		if (error.code !== "ENOENT")
			console.error("Cannot read Rig window preferences.", error.message);
	}

	function attach(app, win, closing) {
		let handoff;
		function activate(_event, _argv, _cwd, data) {
			const accepted = !closing() && !win.isDestroyed();
			if (data?.request) handoff = { request: data.request, accepted };
			if (!accepted) return;
			if (win.isMinimized()) win.restore();
			// Wayland may not report minimization. Electron consumes the launch
			// token from second-instance when requesting activation.
			win.show();
			win.focus();
		}
		if (!second) app.on("second-instance", activate);

		let timer;
		let pending;
		function flush() {
			clearTimeout(timer);
			if (!pending) return;
			try {
				const temp = `${file}.tmp`;
				fs.writeFileSync(temp, JSON.stringify(pending), {
					mode: 0o600,
					flush: true,
				});
				fs.renameSync(temp, file);
				const fd = fs.openSync(directory, "r");
				try {
					fs.fsyncSync(fd);
				} finally {
					fs.closeSync(fd);
				}
				pending = undefined;
			} catch (error) {
				console.error("Cannot save Rig window preferences.", error.message);
			}
		}
		function capture() {
			if (win.isMinimized() || win.isFullScreen()) return;
			const bounds = win.getNormalBounds();
			if (bounds.width <= 0 || bounds.height <= 0) return;
			pending = { bounds, maximized: win.isMaximized() };
			clearTimeout(timer);
			timer = setTimeout(flush, 250);
		}
		win.once("closed", () => {
			app.off("second-instance", activate);
			flush();
		});
		// KWin can send a transient unmaximize while mapping a maximized
		// window. Keep the saved state until the first frame.
		if (saved?.maximized) win.maximize();
		win.once("ready-to-show", () => {
			for (const event of ["resize", "move", "maximize", "unmaximize"])
				win.on(event, capture);
			capture();
		});
		return () => handoff;
	}

	return { options: optionsFor(screen, saved?.bounds), attach };
};
