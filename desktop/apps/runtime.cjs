const { openCatalog } = require("./runtime-releases.cjs");
const { launch, bounded } = require("./runtime-backend.cjs");

async function createRuntime({
	root,
	bundle,
	id,
	selection,
	idleMs = 15 * 60 * 1000,
}) {
	const catalog = await openCatalog(root, id, bundle, selection);
	let backend, stopping, switching, closing, idle;
	let views = 0;
	let requests = 0;
	let drained;

	function admit() {
		if (closing || switching || catalog.uncertain)
			throw Error("App instance is unavailable");
	}

	function stop() {
		if (stopping) return stopping;
		if (!backend) return;
		const current = backend;
		stopping = current.stop().finally(() => {
			// Never hand out a child whose shutdown could not be confirmed.
			if (current.ended) {
				backend = undefined;
				stopping = undefined;
			}
		});
		return stopping;
	}

	function schedule() {
		if (views || requests || closing || switching || !backend) return;
		idle = setTimeout(() => {
			stop()?.catch((error) =>
				console.error("Idle app shutdown failed", error),
			);
		}, idleMs);
		idle.unref();
	}

	function attach() {
		admit();
		clearTimeout(idle);
		views++;
		let detached = false;
		return () => {
			if (detached) return;
			detached = true;
			views--;
			schedule();
		};
	}

	async function acquire() {
		admit();
		clearTimeout(idle);
		requests++;
		let released = false;
		function release() {
			if (released) return;
			released = true;
			requests--;
			if (!requests) drained?.();
			schedule();
		}
		try {
			if (stopping || backend?.ended) await stop();
			backend ??= launch(catalog.active, catalog.owner);
			const current = backend;
			try {
				await current.healthy;
			} catch (error) {
				if (backend === current) await stop();
				throw error;
			}
			return { socketPath: current.socketPath, release };
		} catch (error) {
			release();
			throw error;
		}
	}

	async function drain() {
		if (!requests) return;
		try {
			await bounded(
				new Promise((resolve) => {
					drained = resolve;
				}),
				6000,
				"App requests did not drain",
			);
		} finally {
			drained = undefined;
		}
	}

	async function switchTo(source, requestId) {
		admit();
		if (views) throw Error("Detach app views before switching");
		clearTimeout(idle);
		switching = (async () => {
			await drain();
			await stop();
			await catalog.switchTo(source, requestId, async (candidate) => {
				if (!candidate.command) return;
				backend = launch(candidate, catalog.owner);
				try {
					await backend.healthy;
				} finally {
					await stop();
				}
			});
		})();
		try {
			await switching;
		} finally {
			switching = undefined;
			schedule();
		}
	}

	function close() {
		clearTimeout(idle);
		closing ??= (async () => {
			try {
				await switching?.catch(() => {});
				await drain();
			} finally {
				try {
					await stop();
				} finally {
					await catalog.owner.close();
				}
			}
		})();
		return closing;
	}

	return {
		get uncertain() {
			return catalog.uncertain;
		},
		get bundle() {
			return catalog.active.bundle;
		},
		get requestId() {
			return catalog.active.requestId;
		},
		get version() {
			return catalog.active.version;
		},
		acquire,
		attach,
		switchTo,
		close,
	};
}

module.exports = { createRuntime };
