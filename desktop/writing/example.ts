import { useEffect, useState } from "react";
import type { Item, Turn } from "../conversation/contract";
import { guide, now, sample } from "../conversation/examples";
import type { Conversation } from "../dashboard/contract";
import type { Action, Attempt, Request, Writing } from "./contract";

const permission: Extract<Request, { kind: "command" }> = {
	kind: "command",
	key: "export",
	reason: "Check the route links before printing.",
	command:
		"node scripts/check-links.mjs --guide coastal --include-redirects \\\n  --report reports/links.json",
	cwd: "/work/coastal",
	environmentId: "local",
	networkApprovalContext: { host: "maps.example.org", protocol: "https" },
	accept: true,
};
const second: Request = {
	...permission,
	key: "print",
	command: "node print.mjs --output proof.pdf",
	reason: "Save a print proof.",
	networkApprovalContext: undefined,
	additionalPermissions: { fileSystem: { write: ["/work/coastal"] } },
};
type State = {
	turns: Turn[];
	status: "working" | "stopping" | "stopped" | "finished";
	attempts: Attempt[];
	requests: Request[];
	failure: string | null;
};
function start(scene: string): State {
	const turns = sample();
	turns.at(-1)?.items.pop();
	return {
		turns,
		status: "working",
		attempts: [],
		failure: scene,
		requests:
			scene === "permission"
				? [permission, second]
				: scene === "controls"
					? [
							{
								...permission,
								command: `printf '\u202e'\n${"echo example\n".repeat(50)}echo last`,
								accept: false,
							},
							{ key: "other", kind: "terminal" },
						]
					: [],
	};
}
function append(state: State, item: Item, newTurn = false): State {
	const last = state.turns.at(-1);
	return {
		...state,
		turns:
			newTurn || !last
				? [...state.turns, { id: item.id, items: [item] }]
				: [
						...state.turns.slice(0, -1),
						{ ...last, items: [...last.items, item] },
					],
	};
}
function note(state: State, text: string) {
	return append(state, {
		kind: "notice",
		text,
		id: crypto.randomUUID(),
		atMs: now * 1000,
	});
}
function receive(state: State, a: Attempt) {
	return append(
		{
			...state,
			status: "working",
			attempts: state.attempts.filter((x) => x !== a),
		},
		{
			id: a.id,
			kind: "message",
			from: "user",
			parts: [{ kind: "text", text: a.text }],
			atMs: now * 1000,
		},
		state.status !== "working",
	);
}
function tick(state: State): State {
	if (state.status === "stopping")
		return note(
			{
				...state,
				status: "stopped",
				requests: [],
				attempts: state.attempts.map((a) =>
					a.state === "Sending…" ? { ...a, state: "Checking…" } : a,
				),
			},
			"Stopped by you",
		);
	const pending = state.requests.find(
		(r) => r.kind === "command" && r.answering,
	);
	if (pending)
		return { ...state, requests: state.requests.filter((x) => x !== pending) };
	const a = state.attempts.find(
		(x) => x.state === "Sending…" || x.state === "Checking…",
	);
	if (a) {
		const replace = (next: Attempt): State => ({
			...state,
			failure: null,
			attempts: state.attempts.map((x) => (x === a ? next : x)),
		});
		if (a.state === "Checking…")
			return replace({ ...a, state: "This may not have arrived" });
		if (state.failure === "uncertain")
			return replace({ ...a, state: "Checking…" });
		if (state.failure === "refused")
			return replace({
				...a,
				state: "Not sent",
				warning: "Codex refused this message.",
			});
		if (a.mode === "When it has time" && state.status !== "finished")
			return replace({ ...a, state: "Queued" });
		return receive(state, a);
	}
	if (state.requests.length || state.status !== "working") return state;
	const done = append(
		{ ...state, status: "finished" },
		{
			id: crypto.randomUUID(),
			kind: "message",
			from: "agent",
			parts: [
				{
					kind: "text",
					text: "I’ve updated the coastal guide. The route notes are ready to review.",
				},
			],
			atMs: now * 1000,
		},
	);
	const queued = state.attempts.find((x) => x.state === "Queued");
	return queued ? receive(done, queued) : done;
}
function apply(state: State, action: Exclude<Action, { kind: "edit" }>): State {
	switch (action.kind) {
		case "answer":
			return note(
				{
					...state,
					requests: state.requests.map((r) =>
						r.key === action.key ? { ...r, answering: true } : r,
					),
				},
				action.decision === "accept" ? "Allowed once" : "Denied",
			);
		case "stop":
			return { ...state, status: "stopping" };
		case "remove":
			return {
				...state,
				attempts: state.attempts.filter(
					(a) => a.id !== action.attempt || a.state !== "Queued",
				),
			};
		case "resume": {
			const next = state.attempts.find((x) => x.state === "Queued");
			return next ? receive(state, next) : state;
		}
		case "retry":
		case "send": {
			const source =
				action.kind === "send"
					? action
					: state.attempts.find((a) => a.id === action.attempt);
			if (!source) return state;
			return {
				...state,
				attempts: [
					...state.attempts.filter((a) => a !== source),
					{
						id: crypto.randomUUID(),
						mode: source.mode,
						text: source.text,
						state: "Sending…",
					},
				],
			};
		}
	}
}

export function useExample(scene: string) {
	const [state, set] = useState(() => start(scene));
	const [draft, edit] = useState("");
	const [event, change] = useState("");
	const turn = state.turns.at(-1)?.id ?? "notes";
	const stopped = state.status === "stopped";
	const working = state.status === "working";
	const work: Writing["work"] = working
		? { kind: "running", turn }
		: state.status === "stopping"
			? { kind: "stopping", turn }
			: stopped && state.attempts.some((a) => a.state === "Queued")
				? { kind: "stopped", turn }
				: null;
	useEffect(() => {
		function external() {
			change(location.hash);
			if (location.hash === "#resolved")
				set((old) => ({ ...old, requests: old.requests.slice(1) }));
			if (location.hash === "#restart")
				set((old) => ({
					...old,
					requests: [{ ...permission, key: crypto.randomUUID() }],
				}));
			if (location.hash === "#next")
				set((old) =>
					append(
						old,
						{
							id: crypto.randomUUID(),
							kind: "notice",
							text: "Next turn",
							atMs: null,
						},
						true,
					),
				);
		}
		window.addEventListener("hashchange", external);
		return () => window.removeEventListener("hashchange", external);
	}, []);
	useEffect(() => {
		const busy =
			state.status === "stopping" ||
			state.attempts.some((a) => ["Sending…", "Checking…"].includes(a.state)) ||
			state.requests.some((r) => r.kind === "command" && r.answering);
		if (!busy && (!working || state.requests.length)) return;
		const timer = setTimeout(
			() => set(tick(state)),
			busy
				? 750
				: !state.attempts.length &&
						state.turns.at(-1)?.items.at(-1)?.id === "follow"
					? 60000
					: 5000,
		);
		return () => clearTimeout(timer);
	}, [state, working]);
	const conversation: Conversation = {
		...guide,
		turn,
		watch: event === "#offline" ? "catching up" : "current",
		section: stopped
			? "Interrupted"
			: state.status === "finished"
				? "Your turn"
				: "Working",
		reason: stopped
			? "Stopped by you"
			: state.status === "finished"
				? "Finished"
				: state.requests.length
					? "Asks permission"
					: "Working",
		since: now,
	};
	const writing: Writing = {
		draft,
		requests: state.requests,
		work,
		attempts: state.attempts,
		act(id, action) {
			if (id !== guide.id) return;
			if (action.kind === "edit") {
				edit(action.text);
				return;
			}
			if (action.kind === "send") edit("");
			set(apply(state, action));
		},
	};
	return { conversation, writing, turns: state.turns };
}
