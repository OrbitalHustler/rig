const { lstatSync, realpathSync } = require("node:fs");
const { dirname, isAbsolute, join, sep } = require("node:path");

function present(path) {
	return lstatSync(path, { throwIfNoEntry: false });
}

// Lexical normalization of link/.. can silently select a different database.
function absolute(env, name) {
	const value = env[name] || "";
	if (!isAbsolute(value) || value.split(sep).includes(".."))
		throw new Error(`Set ${name} to an absolute path without .. components.`);
	return value;
}

// Older Electron versions can collapse .. inside a symlink target differently
// from Linux. Never silently switch databases when upgrading an existing alias.
function canonical(path) {
	const native = realpathSync.native(path);
	if (realpathSync(path) !== native)
		throw new Error(
			"Ambiguous profile path. Set RIG_PROFILE_DIR to the verified physical directory.",
		);
	return native;
}

function select(env, checkout) {
	if (env.RIG_PROFILE !== undefined)
		throw new Error(
			"Unset RIG_PROFILE and set RIG_PROFILE_DIR to the absolute path of your existing profile.",
		);
	if (env.RIG_PROFILE_DIR !== undefined)
		return absolute(env, "RIG_PROFILE_DIR");

	const support = join(checkout, ".rig");
	const legacy = join(support, "desktop");
	// A dangling parent must not hide an old profile.
	if (present(support)) {
		canonical(support);
		if (present(legacy))
			throw new Error(
				`Found a legacy profile path at ${legacy}. Set RIG_PROFILE_DIR to that path to keep using it or explicitly choose another directory.`,
			);
	}

	const root = isAbsolute(env.XDG_DATA_HOME || "")
		? absolute(env, "XDG_DATA_HOME")
		: join(absolute(env, "HOME"), ".local/share");
	return join(root, "rig");
}

module.exports = function profileDirectory(env, checkout) {
	const profile = select(env, checkout);
	// Check the nearest existing ancestor before creating anything.
	let ancestor = profile;
	while (!present(ancestor)) ancestor = dirname(ancestor);
	const existing = canonical(ancestor);
	if (
		env.RIG_PROFILE_DIR === undefined &&
		(existing === checkout || existing.startsWith(checkout + sep))
	)
		throw new Error("Choose a RIG_PROFILE_DIR outside this checkout.");
	return profile;
};

// Read-only discovery runs in this release's Electron in Node mode.
if (require.main === module) {
	const profile = module.exports(process.env, dirname(__dirname));
	process.stdout.write(JSON.stringify(realpathSync.native(profile)));
}
