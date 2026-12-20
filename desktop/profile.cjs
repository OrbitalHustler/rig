const {
	lstatSync,
	readFileSync,
	readlinkSync,
	realpathSync,
} = require("node:fs");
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

// Unmarked profiles predate the mover. A marked profile must be the
// original directory, even with an explicit or dispatcher-supplied path.
function verifiedMove(root, file, stat, legacy) {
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
		const { version, id, inode, aliases } = record;
		return (
			Object.keys(record).length === 4 &&
			version === 1 &&
			typeof id === "string" &&
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
				id,
			) &&
			inode === String(lstatSync(root, { bigint: true }).ino) &&
			Array.isArray(aliases) &&
			aliases.length > 0 &&
			aliases.length <= 16 &&
			(!legacy || aliases.includes(legacy)) &&
			aliases.every(
				(alias, i) =>
					typeof alias === "string" &&
					isAbsolute(alias) &&
					canonical(dirname(alias)) === dirname(alias) &&
					readlinkSync(alias) === (aliases[i + 1] ?? root) &&
					canonical(alias) === root,
			)
		);
	} catch {
		return false;
	}
}

function select(env, checkout) {
	if (env.RIG_PROFILE !== undefined)
		throw new Error(
			"Unset RIG_PROFILE and set RIG_PROFILE_DIR to the absolute path of your existing profile.",
		);
	if (env.RIG_PROFILE_DIR !== undefined)
		return { profile: absolute(env, "RIG_PROFILE_DIR") };

	const root = isAbsolute(env.XDG_DATA_HOME || "")
		? absolute(env, "XDG_DATA_HOME")
		: join(absolute(env, "HOME"), ".local/share");
	const profile = join(root, "rig");
	const support = join(checkout, ".rig");
	const legacy = join(support, "desktop");
	// A dangling parent must not hide an old profile.
	if (present(support)) {
		canonical(support);
		if (present(legacy)) return { profile, legacy };
	}
	return { profile };
}

module.exports = function profileDirectory(env, checkout) {
	const { profile, legacy } = select(env, checkout);
	// Check the nearest existing ancestor before creating anything.
	let ancestor = profile;
	while (!present(ancestor)) ancestor = dirname(ancestor);
	const existing = canonical(ancestor);
	const file = join(existing, ".rig-profile.json");
	const stat = ancestor === profile && present(file);
	if (
		(stat || legacy) &&
		(!stat || !verifiedMove(existing, file, stat, legacy))
	)
		throw new Error(
			legacy
				? `Cannot verify legacy profile at ${legacy}. Check the move links or set RIG_PROFILE_DIR to the original physical directory.`
				: `Cannot verify moved profile at ${profile}. Check the original directory and move links.`,
		);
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
