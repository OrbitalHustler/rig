import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import windowState from "./window.cjs";

const primary = { x: 0, y: 24, width: 1440, height: 936 };
const normal = { x: -1200, y: 120, width: 810, height: 510 };

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "rig-window-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const screen = {
		getPrimaryDisplay: () => ({ workArea: primary }),
		getDisplayMatching: () => ({ workArea: { ...primary, x: -1440 } }),
	};
	const app = new EventEmitter();
	function open() {
		const { options, attach } = windowState(root, screen);
		const calls = [];
		const win = Object.assign(new EventEmitter(), {
			options,
			calls,
			bounds: normal,
			isDestroyed: () => false,
			isMinimized: () => win.minimized,
			isMaximized: () => !!win.maximized,
			isFullScreen: () => false,
			getNormalBounds: () => win.bounds,
			maximize() {
				win.maximized = true;
				win.emit("maximize");
			},
			restore: () => calls.push("restore"),
			show: () => calls.push("show"),
			focus: () => calls.push("focus"),
		});
		attach(app, win, () => win.closing);
		return win;
	}
	return { app, screen, open, root };
}

test("only a second launch activates the live editor, even with no minimize signal", (t) => {
	const { app, open } = fixture(t);
	const win = open();
	win.emit("ready-to-show");
	assert.deepEqual(win.calls, []);
	app.emit("second-instance");
	assert.deepEqual(win.calls, ["show", "focus"]);
	win.calls.length = 0;
	win.minimized = true;
	win.closing = true;
	app.emit("second-instance");
	assert.deepEqual(win.calls, []);
	win.closing = false;
	app.emit("second-instance");
	assert.deepEqual(win.calls, ["restore", "show", "focus"]);
	win.emit("closed");
	assert.equal(app.listenerCount("second-instance"), 0);
});

test("keep normal bounds through maximize, interrupted startup and a minimized close", (t) => {
	const { open } = fixture(t);
	const win = open();
	assert.deepEqual(win.options, {
		width: 1120,
		height: 760,
		minWidth: 560,
		minHeight: 360,
	});
	win.emit("ready-to-show");
	win.maximize();
	win.minimized = true;
	win.emit("resize");
	win.emit("closed");
	const mapping = open();
	assert.equal(mapping.maximized, true);
	mapping.maximized = false;
	mapping.emit("unmaximize");
	mapping.emit("closed");
	const restored = open();
	assert.equal(restored.maximized, true);
	assert.deepEqual(restored.options, {
		...normal,
		minWidth: 560,
		minHeight: 360,
	});
	restored.emit("ready-to-show");
	restored.maximized = false;
	restored.emit("unmaximize");
	restored.emit("closed");
	assert.equal(open().isMaximized(), false);
});

test("a placeholder display cannot shrink a new or restored editor to one pixel", (t) => {
	const { open, screen } = fixture(t);
	screen.getPrimaryDisplay = screen.getDisplayMatching = () => ({
		workArea: { x: 0, y: 0, width: 1, height: 1 },
	});
	const win = open();
	assert.deepEqual(win.options, {
		width: 1120,
		height: 760,
		minWidth: 560,
		minHeight: 360,
	});
	win.emit("ready-to-show");
	win.emit("closed");
	assert.equal(open().options.width, normal.width);
});

test("fit the remaining display after disconnect, including tiny work areas", (t) => {
	const { open, screen } = fixture(t);
	const win = open();
	win.emit("ready-to-show");
	win.emit("closed");
	screen.getDisplayMatching = () => ({
		workArea: { x: 20, y: 0, width: 700, height: 400 },
	});
	assert.deepEqual(open().options, {
		x: 20,
		y: 0,
		width: 700,
		height: 400,
		minWidth: 560,
		minHeight: 360,
	});
	screen.getDisplayMatching = () => ({
		workArea: { x: 0, y: 0, width: 480, height: 320 },
	});
	assert.deepEqual(open().options, {
		x: 0,
		y: 0,
		width: 480,
		height: 320,
		minWidth: 480,
		minHeight: 320,
	});
});

test("publish settled changes before close, keep the previous file on a failed rename", (t) => {
	const { open, root } = fixture(t);
	const win = open();
	win.emit("ready-to-show");
	win.bounds = { ...normal, width: 920 };
	win.emit("resize");
	const file = join(root, "window.json");
	assert.equal(fs.existsSync(file), false);
	t.mock.timers.tick(250);
	assert.equal(fs.statSync(file).mode & 0o777, 0o600);
	const messages = [];
	t.mock.method(console, "error", (...args) => messages.push(args));
	t.mock.method(fs, "renameSync", () => {
		throw new Error("disk full");
	});
	win.bounds = { ...normal, width: 960 };
	win.emit("resize");
	win.emit("closed");
	assert.equal(open().options.width, 920);
	assert.deepEqual(messages, [
		["Cannot save Rig window preferences.", "disk full"],
	]);
});

test("preference read errors report and leave the editor usable", (t) => {
	const { open } = fixture(t);
	const messages = [];
	t.mock.method(console, "error", (...args) => messages.push(args));
	t.mock.method(fs, "readFileSync", () => {
		throw new Error("permission denied");
	});
	const win = open();
	assert.equal(win.options.width, 1120);
	assert.deepEqual(messages, [
		["Cannot read Rig window preferences.", "permission denied"],
	]);
	win.emit("ready-to-show");
	win.emit("closed");
});

test("desktop dates and disclosures use the shared controls", () => {
	for (const file of fs.readdirSync("desktop", { recursive: true })) {
		if (!/\.tsx?$/.test(file) || file.includes("node_modules/")) continue;
		const source = fs.readFileSync(join("desktop", file), "utf8");
		assert.doesNotMatch(source, /\.toLocale(?:Date|Time)?String\(/, file);
		if (file !== "summary.tsx") assert.doesNotMatch(source, /<summary\b/, file);
	}
});
