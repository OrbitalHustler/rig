// The gateway keeps one unresolved edit per view across guest replacement.
const timeout = 10000;

export async function request(url, options) {
	const response = await fetch(url, {
		signal: AbortSignal.timeout(timeout),
		...options,
	});
	if (!response.ok) throw new Error(url, { cause: response.status });
	return response.status === 204 ? null : response.json();
}

export function connect({ describe, render }) {
	const footer = document.querySelector("footer");
	footer.innerHTML = `
		<div><span role="status"></span><button type="button" hidden>Reconnect</button></div>
		<div hidden><span role="alert"></span>
		<button type="button">Retry</button><button type="button">Discard</button></div>`;
	const [reconnect, retry, discard] = footer.querySelectorAll("button");
	const [status, alert] = footer.querySelectorAll("span");
	let state,
		pending,
		stream,
		busy = "",
		confirmed,
		problem = "",
		online = false,
		failed = false;

	// A visit can end before Chromium delivers the POST to the local gateway.
	Object.defineProperty(window, "rigPendingCommand", { get: () => pending });
	function editable() {
		return online && !pending && !busy;
	}

	function update() {
		document.documentElement.toggleAttribute("data-rig-dirty", !!pending);

		render(state, editable(), failed);
		reconnect.hidden = !failed;
		status.textContent = failed
			? "Disconnected. Data may be out of date."
			: !online
				? "Connecting…"
				: busy ||
					(confirmed && confirmed < state.revision
						? `Saved at revision ${confirmed} · Current revision ${state.revision}`
						: `Revision ${state.revision}`);
		alert.parentElement.hidden = !pending || busy;
		if (pending)
			alert.textContent = `${describe(JSON.parse(pending.body))} · ${problem}`;
	}

	function disconnect(source) {
		source.close();
		if (source !== stream) return;
		stream = null;
		online = false;
		failed = true;
		update();
	}

	async function refresh(source) {
		if (!source) return;
		try {
			const latest = await request("/api/state");
			if (source !== stream) return;
			if (!state || latest.revision >= state.revision) state = latest;
			online = true;
			update();
		} catch {
			disconnect(source);
		}
	}

	async function start() {
		failed = false;
		update();
		try {
			// Do not overwrite an in-memory edit if the initial write failed.
			pending ??= await request("/rig/pending");
			if (pending && !problem)
				problem = "Unconfirmed. Retry to check or apply.";
			const source = new EventSource("/api/events");
			stream = source;
			// EventSource has no open timeout. Once connected the backend
			// sends a revision or a heartbeat at least every 15 seconds.
			let timer = setTimeout(() => disconnect(source), timeout);
			const alive = () => {
				clearTimeout(timer);
				timer = setTimeout(() => disconnect(source), 35000);
			};
			source.addEventListener("heartbeat", alive);
			source.onmessage = () => {
				alive();
				refresh(source);
			};
			source.onerror = () => {
				clearTimeout(timer);
				disconnect(source);
			};
			update();
		} catch {
			failed = true;
			update();
		}
	}

	async function resolve(send) {
		if (busy || !pending) return;
		busy = send ? "Saving…" : "Discarding…";
		update();
		const { body, revision, key } = pending;
		const headers = { "Idempotency-Key": key };
		try {
			if (send && !confirmed) {
				const receipt = await request("/api/command", {
					method: "POST",
					body,
					headers: {
						...headers,
						"Content-Type": "application/json",
						"If-Match": revision,
					},
				});
				confirmed = receipt.revision;
			}
			await request("/rig/pending", { method: "DELETE", headers });
			pending = null;
			problem = "";
		} catch (error) {
			if (!send) problem = "Could not discard. Try again.";
			else if (confirmed) problem = "Saved. Retry to clear the reminder.";
			else if (error.cause === 412 || error.cause === 409) {
				problem = "Conflict. Discard to edit the latest revision.";
				retry.hidden = true;
			} else if (error.cause === 507)
				problem = "Could not save locally. Retry before closing Rig.";
			else if (error.cause === 503)
				problem = "Storage error. Retry to check or apply.";
			else problem = "Unconfirmed. Retry to check or apply.";
		}
		// A retry can return a historic receipt. Always read current state.
		await refresh(stream);
		busy = "";
		update();
	}

	reconnect.onclick = start;
	retry.onclick = () => resolve(true);
	discard.onclick = () => resolve(false);
	start();
	return {
		reconnect: start,
		submit(command, base = state?.revision) {
			if (!editable()) return;
			confirmed = null;
			retry.hidden = false;
			pending = {
				body: JSON.stringify(command),
				revision: `"${base}"`,
				key: crypto.randomUUID(),
			};
			resolve(true);
		},
	};
}
