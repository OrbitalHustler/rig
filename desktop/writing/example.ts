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
	status: "cut" | "working" | "stopping" | "stopped" | "finished";

	requests: Request[];
	failure: string | null;
};
function start(scene: string): State {
	const turns = sample();
	turns.at(-1)?.items.pop();
	return {
		turns,
		status: scene === "cut" ? "cut" : "working",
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
function attempts(state: State) {
	return state.turns.flatMap((t) =>
		t.items.filter((i) => i.kind === "attempt"),
	);
}
function revise(state: State, change: (a: Attempt) => Item | null): State {
	return {
		...state,
		turns: state.turns.map((t) => ({
			...t,
			items: t.items.flatMap((i) =>
				i.kind === "attempt" ? (change(i) ?? []) : i,
			),
		})),
	};
}
function receive(state: State, a: Attempt): State {
	const message: Item = {
		id: a.id,
		kind: "message",
		from: "user",
		parts: [{ kind: "text", text: a.text }],
		atMs: a.atMs,
	};
	if (a.state === "Queued")
		return append(
			revise({ ...state, status: "working" }, (x) => (x === a ? null : x)),
			message,
			true,
		);
	const confirmed = revise(state, (x) => (x === a ? message : x));
	if (a.state === "This may not have arrived" || state.status === "working")
		return confirmed;
	// Start the turn at this message. Faster follow-up sends stay after it.
	const last = confirmed.turns.at(-1);
	if (!last) return confirmed;
	const index = last.items.indexOf(message);
	return {
		...confirmed,
		status: "working",
		turns: [
			...confirmed.turns.slice(0, -1),
			{ ...last, items: last.items.slice(0, index) },
			{ id: a.id, items: last.items.slice(index) },
		],
	};
}
function tick(state: State): State {
	if (state.status === "stopping")
		return note(
			revise({ ...state, status: "stopped", requests: [] }, (a) =>
				a.state === "Sending…" ? { ...a, state: "Checking…" } : a,
			),
			"Stopped by you",
		);
	const pending = state.requests.find(
		(r) => r.kind === "command" && r.answering,
	);
	if (pending)
		return { ...state, requests: state.requests.filter((x) => x !== pending) };
	const a = attempts(state).find(
		(x) => x.state === "Sending…" || x.state === "Checking…",
	);
	if (a) {
		const replace = (next: Attempt) =>
			revise({ ...state, failure: null }, (x) => (x === a ? next : x));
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
	const queued = attempts(state).find((x) => x.state === "Queued");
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
			return revise(state, (a) =>
				a.id === action.attempt && a.state === "Queued" ? null : a,
			);
		case "resume": {
			const next = attempts(state).find((x) => x.state === "Queued");
			return next
				? receive(state, next)
				: append(
						{ ...state, status: "working" },
						{
							kind: "notice",
							id: crypto.randomUUID(),
							text: "Resumed",
							atMs: now * 1000,
						},
						true,
					);
		}
		case "retry":
		case "send": {
			const source =
				action.kind === "send"
					? action
					: attempts(state).find((a) => a.id === action.attempt);
			if (!source) return state;
			return append(
				action.kind === "retry"
					? revise(state, (x) => (x === source ? null : x))
					: state,
				{
					kind: "attempt",
					id: crypto.randomUUID(),
					mode: source.mode,
					text: source.text,
					state: "Sending…",
					atMs: now * 1000,
				},
			);
		}
	}
}

export function useExample(scene: string) {
	const [state, set] = useState(() => start(scene));
	const [draft, edit] = useState("");
	const [event, change] = useState("");
	const turn = state.turns.at(-1)?.id ?? "notes";
	const stopped = state.status === "stopped" || state.status === "cut";
	const working = state.status === "working";
	const work: Writing["work"] = working
		? { kind: "running", turn }
		: state.status === "stopping"
			? { kind: "stopping", turn }
			: stopped
				? { kind: "stopped", turn }
				: null;
	useEffect(() => {
		function external() {
			change(location.hash);
			if (location.hash === "#confirmed")
				set((old) => {
					const a = attempts(old).find(
						(i) => i.state === "This may not have arrived",
					);
					return a ? receive(old, a) : old;
				});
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
			attempts(state).some((a) =>
				["Sending…", "Checking…"].includes(a.state),
			) ||
			state.requests.some((r) => r.kind === "command" && r.answering);
		if (!busy && (!working || state.requests.length)) return;
		const timer = setTimeout(
			() => set(tick(state)),
			busy
				? 750
				: !attempts(state).length &&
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
		reason:
			state.status === "cut"
				? "Cut off"
				: stopped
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
		queued: attempts(state).filter((a) => a.state === "Queued").length,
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
