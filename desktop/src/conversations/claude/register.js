// Session-local state is repeated until Core acknowledges it. Core alone owns the outbox.
const address = __RIG_ADDRESS__;
let partial = "",
	choice = null;
let sequence = 0,
	turn = null,
	receipt = null,
	permission = null,
	answer = null,
	sending = false;
async function run($) {
	const session = await $.session.id();
	for (;;) {
		try {
			if ((await $.session.id()) !== session) return;
			const snapshot = receipt;
			const response = await $.http.fetch("http://rig/claude", {
				method: "POST",
				socketPath: address.socket,
				timeoutMs: 13000,
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					...address,
					session,
					turn,
					partial,
					receipt: snapshot,
					permission,
					sending,
					canSteer: true,
				}),
			});
			if (response.ok) {
				if ((await $.session.id()) !== session) return;
				const action = JSON.parse(response.text);
				if (receipt === snapshot) receipt = null;
				if (action.stop && action.stop === turn?.id && !turn.reason)
					await $.turn.abort({ turnId: action.stop });
				if (permission && action.key === permission.key)
					answer = action.decision;
				if (action.client && !sending) {
					sending = true;
					choice = action.choice;
					void $.prompt
						.submit({ text: action.text, asUser: action.personal, wait: false })
						.then(
							(result) => {
								receipt = {
									client: action.client,
									ok: result.text === action.text,
									turn: turn?.id,
								};
								sending = false;
							},
							() => {
								receipt = { client: action.client, ok: false };
								sending = false;
							},
						);
				}
			}
		} catch {}
		await $.clock.sleep(turn && !turn.reason ? 280 : 350);
	}
}
export function register(on) {
	on("session.start", ($, e, next) => {
		void run($);
		return next(e);
	});
	// biome-ignore lint/correctness/noUnusedFunctionParameters: Claude requires the literal hook signature.
	on("turn.step", async function* ($, e, next) {
		if (e.agentId) return yield* next(e);
		partial = "";
		const options = choice ?? {};
		const stream = next({
			...e,
			...(options.model ? { model: options.model } : {}),
			...(options.effort ? { effort: options.effort } : {}),
		});
		for await (const chunk of stream) {
			if (chunk.kind === "text" && partial.length < 64000)
				partial += chunk.text;
			yield chunk;
		}
		partial = "";
		return await stream.result;
	});
	on("turn.start", async ($, e, next) => {
		if (!e.agentId) {
			partial = "";
			turn = { id: e.turnId };
			turn.at = await $.clock.now();
		}
		return next(e);
	});
	on("turn.complete", async ($, e, next) => {
		if (!e.agentId) {
			partial = "";
			turn = {
				id: e.turnId,
				at: turn?.at,
				ended: await $.clock.now(),
				reason: e.reason,
				answer: e.answer?.slice(-2048),
			};
		}
		return next(e);
	});
	on("classic.PermissionRequest", async ($, e, next) => {
		if (!turn || permission) return next(e);
		permission = {
			key: `${turn.id}-${++sequence}`,
			tool: e.tool_name,
			input: e.tool_input,
		};
		try {
			for (let i = 0; i < 600 && !next.signal.aborted; i++) {
				if (answer) return { decision: { behavior: answer } };
				await $.clock.sleep(250);
			}
			return next(e);
		} finally {
			permission = null;
			answer = null;
		}
	});
}
