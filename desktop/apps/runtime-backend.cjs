const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { unlink } = require("node:fs/promises");
const http = require("node:http");
const { setTimeout: delay } = require("node:timers/promises");

async function ready(socketPath, signal) {
	while (true) {
		signal.throwIfAborted();
		try {
			const status = await new Promise((resolve, reject) => {
				http
					.get(
						{ socketPath, path: "/api/health", agent: false, signal },
						(response) => {
							response.once("error", reject);
							response.once("end", () => resolve(response.statusCode));
							response.resume();
						},
					)
					.once("error", reject);
			});
			if (status !== 200) throw Error(`App health check returned ${status}`);
			return;
		} catch (error) {
			if (!["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error;
			await delay(25, undefined, { signal });
		}
	}
}

async function bounded(promise, ms, message) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(Error(message)), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

function launch({ bundle, data, command }, owner) {
	if (!command) throw Error("This app has no backend");
	// Short Linux paths even under a long fixture profile. FD 3 is the
	// instance directory, inherited across exec along with the owner lock.
	const name = `backend-${randomUUID()}.sock`;
	const socketPath = `/proc/self/fd/${owner.fd}/${name}`;
	const child = spawn(command[0], command.slice(1), {
		cwd: bundle,
		stdio: ["pipe", "ignore", "inherit", owner.fd],
		env: {
			PATH: process.env.PATH,
			PYTHONDONTWRITEBYTECODE: "1",
			RIG_APP_DATA: data,
			RIG_APP_SOCKET: `/proc/self/fd/3/${name}`,
		},
	});
	const abort = new AbortController();
	let ended = false;
	const exit = new Promise((resolve) => {
		child.once("error", (error) => abort.abort(error));
		child.once("close", (code, signal) => {
			ended = true;
			abort.abort(Error(`App backend exited (${signal ?? code})`));
			resolve(code);
		});
	});
	const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]);
	let passed = false;
	const healthy = ready(socketPath, signal).then(
		() => {
			passed = true;
		},
		(error) => {
			throw signal.aborted ? signal.reason : error;
		},
	);

	async function stop() {
		if (ended) return;

		child.stdin.destroy();
		try {
			await bounded(exit, 2000, "App backend did not stop on EOF");
		} catch (error) {
			child.kill("SIGKILL");
			await bounded(exit, 2000, "Could not reap app backend");
			throw error;
		}
		// A candidate that fails while flushing its database is not ready
		// to publish, even if the HTTP health probe succeeded.
		if (passed && (await exit) !== 0) throw abort.signal.reason;
	}

	return {
		socketPath,
		healthy,
		get ended() {
			return ended;
		},
		async stop() {
			try {
				await stop();
			} finally {
				await unlink(socketPath).catch((error) => {
					if (error.code !== "ENOENT") throw error;
				});
			}
		},
	};
}

module.exports = { launch, bounded };
