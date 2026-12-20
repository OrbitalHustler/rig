const { lstatSync, readFileSync, realpathSync } = require("node:fs");
const { dirname, isAbsolute, join, resolve, sep } = require("node:path");

function present(path) {
	return lstatSync(path, { throwIfNoEntry: false });
}

// Lexical normalization of link/.. can silently select a different database.
function absolute(env, name) {
	const value = env[name] || "";
	if (!isAbsolute(value) || value.split(sep).includes(".."))
		throw new Error(`Set ${name} to an absolute path without .. components.`);
	return resolve(value);
}

function verifiedProfile(root, file, stat) {
	try {
		if (!present(join(root, "pages.sqlite"))?.isFile()) return false;
		if (
			!stat.isFile() ||
			stat.uid !== process.getuid() ||
			stat.nlink !== 1 ||
			(stat.mode & 0o7777) !== 0o600 ||
			stat.size > 65536
		)
			return false;
		const record = JSON.parse(readFileSync(file, "utf8"));
		const { version, id, inode } = record;
		return (
			Object.keys(record).length === 3 &&
			version === 1 &&
			typeof id === "string" &&
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
				id,
			) &&
			inode === String(lstatSync(root, { bigint: true }).ino)
		);
	} catch {
		return false;
	}
}

function select(env) {
	if (env.RIG_PROFILE !== undefined)
		throw new Error(
			"Unset RIG_PROFILE and set RIG_PROFILE_DIR to the absolute path of your existing profile.",
		);
	if (env.RIG_PROFILE_DIR !== undefined)
		return absolute(env, "RIG_PROFILE_DIR");

	const root = isAbsolute(env.XDG_DATA_HOME || "")
		? absolute(env, "XDG_DATA_HOME")
		: join(absolute(env, "HOME"), ".local/share");
	return join(root, "rig");
}

module.exports = function profileDirectory(env, checkout) {
	const profile = select(env);
	// Check the nearest existing ancestor before creating anything.
	let ancestor = profile;
	while (!present(ancestor)) ancestor = dirname(ancestor);
	if (realpathSync.native(ancestor) !== ancestor)
		throw new Error(
			"Set RIG_PROFILE_DIR to a physical directory without symlinks.",
		);
	const file = join(profile, ".rig-profile.json");
	const stat = ancestor === profile && present(file);
	if (stat && !verifiedProfile(profile, file, stat))
		throw new Error(
			`Cannot verify profile at ${profile}. Check the original directory and marker.`,
		);
	if (
		env.RIG_PROFILE_DIR === undefined &&
		(profile === checkout || profile.startsWith(checkout + sep))
	)
		throw new Error("Choose a RIG_PROFILE_DIR outside this checkout.");
	return profile;
};

// Read-only discovery runs in this release's Electron in Node mode.
if (require.main === module) {
	const profile = module.exports(process.env, dirname(__dirname));
	process.stdout.write(JSON.stringify(realpathSync.native(profile)));
}
