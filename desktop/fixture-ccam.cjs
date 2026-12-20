#!/usr/bin/node
// Installed only in a temporary desktop test HOME.
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join, dirname } = require("node:path");
const { randomUUID } = require("node:crypto");
const home = process.env.HOME;
const file = join(home, "inventory.json");
const account =
	existsSync(join(home, "switch")) || existsSync(".other-account")
		? "other"
		: "personal";
const remapped =
	existsSync(join(home, "remap")) ||
	(existsSync(join(home, "remap-after-grant")) &&
		existsSync(join(home, account, ".claude.json")));
const dir = join(home, remapped ? "other" : account);
const args = process.argv.slice(2);
const rows = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
const flag = (name) => existsSync(join(home, name));
if (args[0] === "list") console.log(JSON.stringify([{ name: account, dir }]));
else if (args[1] === "--dry-run") {
	if (flag("refuse") && args[2] === account) process.exit(1);
	if (flag("stall")) setTimeout(() => process.exit(1), 30000);
	console.log(
		`CLAUDE_CONFIG_DIR=${dir} CCAM_PROFILE=${account} ${home}/.local/bin/claude --bg`,
	);
} else if (args[0] !== "run" || args[1] !== account) process.exit(1);
else if (args[2] === "agents") {
	if (flag("no-inventory")) process.exit(1);
	console.log(JSON.stringify(flag("hidden") ? [] : rows));
} else if (args[2] === "--bg" && args[3] === "--name" && args.length === 5) {
	writeFileSync(join(home, "dispatched"), "bg\n", { flag: "a" });
	const legacy = join(dir, ".config.json");
	const settings = JSON.parse(
		readFileSync(
			existsSync(legacy) ? legacy : join(dir, ".claude.json"),
			"utf8",
		),
	);
	if (
		settings.projects[dirname(process.cwd())]?.hasTrustDialogAccepted !== true
	)
		process.exit(2);
	if (flag("untrusted")) {
		console.error(
			"Workspace not trusted. Run `claude` in " +
				process.cwd() +
				" once and accept the trust prompt, then retry.",
		);
		if (flag("extra")) console.error("other diagnostic");
		if (flag("stdout")) console.log("unexpected receipt");
		if (flag("wrong-status")) process.exit(2);
		if (!flag("conflict")) process.exit(1);
	}
	const id = randomUUID().slice(0, 8);
	rows.push({
		id,
		sessionId: randomUUID(),
		kind: "background",
		state: "blocked",
		name: args[4],
		cwd: process.cwd(),
		pid: 123,
	});
	writeFileSync(file, JSON.stringify(rows));
	if (flag("lost") || flag("conflict")) process.exit(1);
	console.log("claude attach", id);
} else process.exit(1);
