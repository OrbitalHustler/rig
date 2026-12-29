import { useState } from "react";
import { chat } from "../beside/related";
import { Conversation as Reader } from "../conversation/Conversation";
import { peopleLinks, type Turn } from "../conversation/contract";
import { detail, now } from "../conversation/examples";
import type {
	Conversation,
	DashboardProps,
	Navigate,
	Target,
} from "../dashboard/contract";
import { projectedNow } from "../dashboard/generated";
import { Open } from "../dashboard/TeamCard";
import { many, manyRows } from "../nodes/generated";
import { page } from "../nodes/inside";
import { type Draft, type Launch, NodePage } from "../nodes/NodePage";
import { applyCard } from "../questions/example";
import { outline } from "../tree";
import type { Writing } from "../writing/contract";
import { append, apply, attempts, type State, tick } from "../writing/example";

const { byId, ancestors, children } = outline(many.tree, new Set<string>());
export const path = (id: string) =>
	[...ancestors(id)]
		.reverse()
		.concat(id)
		.map((id) => ({ id, name: byId.get(id)?.name ?? id }));
const questions: Record<string, string[]> = {
	"5": [
		"Should I lead with a worked example?",
		"Include the keyboard shortcuts on each page?",
	],
	"42": [
		"Which day do we move?",
		"Book the larger van?",
		"Who holds the spare key?",
		"Is the lift reserved?",
		"Keep the bookcase?",
		"When can the painter start?",
		"Cancel the old contract?",
		"Do we need storage?",
		"Who takes the plants?",
		"Should I confirm the quote?",
	],
};
const lines: Record<string, string> = {
	"1": "The new editor saves a draft after every change. I’m checking recovery after a restart.",
	"2": "I’ve moved the page history into the new table. Migration tests are next.",
	"3": "Run the migration tests against a disposable database.",
	"4": "The editor keeps your selection when the file changes.",
	"5": "The first chapter is ready for a read.",
	"13": "The two versions agree on all the saved pages. Can I close the comparison?",
	"15": "Quick open keeps the selection when the window shrinks.",
	"16": "Do you want the daily total in local time or UTC?",
	"42": "The movers can come on Friday or Saturday. I’ll check the last three quotes.",
	"56": "The kitchen is packed. I’m waiting for the living room.",
	"63": "Order 40 metres of bubble wrap before the shop closes.",
};
type Entry = {
	row: Conversation;
	state: State;
	draft: string;
	mode: Writing["mode"];
	previous?: Conversation;
};
function example(row: Conversation, first?: string): Entry {
	const { id, name } = row;
	const node = row.nodes[0]?.at(-1);
	const text =
		lines[id] ??
		(row.activity === "Finished"
			? "The review is complete. Should I publish the notes?"
			: row.activity === "Asleep"
				? "I’ll check again in an hour."
				: row.activity === "Waiting"
					? "Check the latest figures before I continue."
					: `Reviewing the notes for ${name.toLowerCase()}.`);
	const parts = questions[id] ?? [];
	const turn: Turn = {
		id: row.turn ?? id,
		items: [
			{
				id: "start",
				kind: "message",
				from: "user",
				parts: [
					{
						kind: "text",
						text:
							first ??
							`Please take care of **${name}**.${node ? ` Start with [${node.name}](rig:node/${node.id}).` : ""}`,
					},
				],
				atMs: (now - 3600) * 1000,
			},
		],
	};
	if (!first) {
		const team = manyRows.filter((r) => r.pilot === id);
		if (team.length)
			turn.items.push({
				id: "team",
				kind: "message",
				from: "agent",
				parts: [
					{
						kind: "text",
						text:
							"I’ve split the work between\n\n" +
							team.map((r) => `- [${r.name}](rig:chat/${r.id})`).join("\n"),
					},
				],
				atMs: (now - 3000) * 1000,
			});
		turn.items.push({
			kind: "message",
			id: "response",
			from: "agent",
			parts: [{ kind: "text", text }],
			atMs: (now - 90) * 1000,
		});
	}
	const batch = parts.map((text, i) => ({
		text,
		id: String(i),
		moment: String(i),
		choices: (id === "42" && !i
			? ["Friday", "Saturday", "Either day"]
			: ["Yes", "No"]
		).map((label) => ({ label })),
		ownWords: true,
		draft: { words: "" },
	}));
	if (batch.length)
		turn.items.push({
			kind: "asked",
			id: "asked",
			questions: batch,
			atMs: (now - 60) * 1000,
		});
	return {
		draft: "",
		mode: "Now",
		row: {
			...row,
			since: row.since === null ? null : now - (projectedNow - row.since),
			line: first ? { kind: "task", text: first } : { kind: "reply", text },
		},
		state: {
			turns: [turn],
			status: ["Working", "Waiting"].includes(row.activity)
				? "working"
				: "finished",
			failure: null,
			cards: {
				scene: "frame",
				groups: batch.length ? [{ key: id, questions: batch }] : [],
				inbox: [],
				retained: [],
			},
			requests:
				row.reason === "Asks permission"
					? [
							{
								key: id,
								kind: "command",
								accept: true,
								command:
									id === "3"
										? "cargo test --test migration -- --nocapture"
										: `node check.mjs --review "${name}"`,
								cwd: "/work/example",
								reason: text,
							},
						]
					: [],
		},
	};
}
function changed(entry: Entry, state: State): Entry {
	const questions = state.cards?.groups.flatMap((g) => g.questions).length ?? 0;
	const stopped = state.status === "stopped";
	const row: Conversation = {
		...entry.row,
		questions,
		turn: state.turns.at(-1)?.id ?? null,
		mail: [],
		watches: [],
		since: now,
		history: String(Number(entry.row.history ?? 0) + 1),
		action: stopped ? "Done" : null,
		activity: stopped
			? "Interrupted"
			: state.requests.length
				? "Waiting"
				: "Working",
		section: stopped
			? "Interrupted"
			: questions || state.requests.length
				? "Your turn"
				: "Working",
		reason: stopped
			? "Stopped by you"
			: state.requests.length
				? "Asks permission"
				: questions
					? "Needs an answer"
					: "Working",
	};
	return { ...entry, state, row };
}
export function useWorld(lot: boolean) {
	const tree = lot ? many.tree : many.tree.slice(0, 20);
	const [drafts] = useState(() => new Map<string, Draft>());
	const [, refreshDraft] = useState(0);
	const [entries, set] = useState(
		() =>
			new Map(
				(lot ? manyRows : manyRows.slice(0, 41)).map((row) => [
					row.id,
					example(row),
				]),
			),
	);
	function update(id: string, change: (entry: Entry) => Entry) {
		set((all) => {
			const old = all.get(id);
			return old ? new Map(all).set(id, change(old)) : all;
		});
	}
	const rows = Array.from(entries.values(), (e) => e.row);
	const links = peopleLinks(rows);
	for (const { id, name } of tree)
		links[`rig:node/${id}`] = { kind: "node", id, name };
	const act: DashboardProps["act"] = async (click) => {
		const e = entries.get(click.id);
		if (
			!e ||
			e.row.turn !== click.turn ||
			e.row.history !== click.history ||
			e.row.action !== click.action
		)
			return "stale";
		update(click.id, (old) => {
			if (old.row !== e.row) return old;
			const done = click.action === "Done";
			const row: Conversation = done
				? {
						...old.row,
						activity: "Done",
						section: "Done recently",
						reason: "Done",
						since: now,
						action: "Undo",
					}
				: (old.previous ?? {
						...old.row,
						activity: "Finished",
						section: "Your turn",
						reason: "Finished",
						action: "Done",
					});
			return {
				...old,
				previous: done ? old.row : undefined,
				row: { ...row, history: String(Number(click.history) + 1) },
			};
		});
		return "applied";
	};
	const launch: Launch = async ({ key, node, text }) => {
		const row: Conversation = {
			id: key,
			turn: key,
			name: text.trim().split(/\s+/).slice(0, 6).join(" ").slice(0, 60),
			nodes: node ? [path(node)] : [],
			agent: "codex",
			activity: "Working",
			section: "Working",
			reason: "Working",
			questions: 0,
			mail: [],
			action: null,
			watches: [],
			watch: "current",
			since: projectedNow,
		};
		set((old) =>
			old.has(key) ? old : new Map(old).set(key, example(row, text)),
		);
		return { started: chat(row) };
	};
	function writing(id: string): Writing | undefined {
		const entry = entries.get(id);
		if (!entry) return;
		const { state, draft } = entry;
		const turn = state.turns.at(-1)?.id ?? id;
		return {
			draft,
			mode: entry.mode,
			chooseMode: (mode) => update(id, (old) => ({ ...old, mode })),
			queued: attempts(state).filter((a) => a.state === "Queued").length,
			requests: state.requests,
			work:
				state.status === "working"
					? { kind: "running", turn }
					: state.status === "stopped"
						? { kind: "stopped", turn }
						: null,
			act(who, action) {
				if (who !== id) return;
				update(id, (old) => {
					if (action.kind === "edit") return { ...old, draft: action.text };
					if (
						action.kind === "answer" &&
						!old.state.requests.some((r) => r.key === action.key)
					)
						return old;
					let next = apply(old.state, action);
					if (action.kind !== "remove" && action.kind !== "resume")
						next = tick(next);
					return {
						...changed(old, next),
						mode: action.kind === "send" ? "Now" : old.mode,
						draft: action.kind === "send" ? "" : old.draft,
					};
				});
			},
		};
	}
	function draft(id: string) {
		let d = drafts.get(id);
		if (!d) {
			d = { text: "", changed: () => refreshDraft((n) => n + 1) };
			drafts.set(id, d);
		}
		return d;
	}
	function render(target: Target, open: Navigate, middle = false) {
		const { id } = target;
		if (target.kind === "node") {
			const linked = rows.filter((r) =>
				r.nodes.some((p) => p.at(-1)?.id === id),
			);
			return (
				<NodePage
					node={target}
					draft={draft(id)}
					launch={middle ? launch : undefined}
					open={open}
				>
					{(children.get(id) ?? [])
						.filter((n) => tree.includes(n))
						.map((n) => (
							<Open key={n.id} open={open} target={page(n)}>
								{n.name}
							</Open>
						))}
					{linked.map((r) => (
						<p key={r.id}>
							<Open open={open} target={chat(r)}>
								{r.name}
							</Open>{" "}
							{r.line?.text}
						</p>
					))}
				</NodePage>
			);
		}
		const entry = entries.get(id);
		if (!entry) return null;
		const { row, state } = entry;
		return (
			<Reader
				conversation={row}
				links={links}
				open={open}
				detail={detail}
				turns={state.turns}
				writing={writing(id)}
				now={now}
				cards={
					state.cards && {
						...state.cards,
						act: (who, action) =>
							update(who, (old) => {
								if (!old.state.cards) return old;
								const { cards, entry } = applyCard(
									old.state.cards,
									action,
									old.state.status === "stopped",
								);
								const next = { ...old.state, cards };
								return entry
									? changed(old, append(next, entry))
									: { ...old, state: next };
							}),
					}
				}
			/>
		);
	}
	function attach(id: string, node: string) {
		update(id, (e) => {
			const nodes = [path(node)];
			return {
				...e,
				row: { ...e.row, nodes },
				previous: e.previous && { ...e.previous, nodes },
			};
		});
	}
	return { draft, tree, launch, attach, rows, render, writing, act, now };
}
