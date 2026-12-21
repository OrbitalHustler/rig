const { execFile } = require("node:child_process");
const { lstatSync } = require("node:fs");
const { join, isAbsolute } = require("node:path");
const { reviewAutomatic } = require("./journal.cjs");
const profileDirectory = require("./profile.cjs");

const valid = (id) =>
	typeof id === "string" &&
	/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);

function run(binary, args, input, signal) {
	return new Promise((resolve, reject) => {
		const child = execFile(
			join(__dirname, "../target/debug", binary),
			args,
			{
				env: { HOME: process.env.HOME },
				timeout: 8000,
				killSignal: "SIGKILL",
				maxBuffer: 8 * 1024 * 1024,
				encoding: "buffer",
			},
			(error, stdout) => {
				signal?.removeEventListener("abort", abort);
				if (error || signal?.aborted)
					reject(new Error("Journal command failed"));
				else resolve({ code: 0, stdout: stdout.toString() });
			},
		);
		// Keep the callback tied to process close even on cancellation.
		function abort() {
			child.kill("SIGKILL");
		}
		signal?.addEventListener("abort", abort, { once: true });
		child.stdin.on("error", abort).end(input);
	});
}

async function main(args) {
	const [profile, rig, version] = args;
	if (
		args.length !== 3 ||
		!valid(rig) ||
		!valid(version) ||
		!isAbsolute(process.env.HOME) ||
		profileDirectory({ RIG_PROFILE_DIR: profile }) !== profile ||
		!lstatSync(join(profile, "pages.sqlite")).isFile()
	)
		return { outcome: "refused" };

	const controller = new AbortController();
	const stop = () => controller.abort();
	process.on("SIGTERM", stop);
	process.on("SIGINT", stop);
	return reviewAutomatic(
		{ profile, run, valid, signal: controller.signal },
		rig,
		version,
	);
}

main(process.argv.slice(2))
	.catch(() => {
		process.exitCode = 1;
		return { outcome: "unavailable" };
	})
	.then((result) => process.stdout.write(`${JSON.stringify(result)}\n`));
