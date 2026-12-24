import { type ReactNode, useEffect, useState } from "react";
import type { SeeEvent } from "./dashboard/contract";
import { Icon } from "./icon";
import type { JournalEntry, Snapshot } from "./journal";
import { PageEdit } from "./page-history";
import { nameOf } from "./tree";
import type { Workspace } from "./workspace";
export type Action = {
	kind: "Added" | "Started" | "Told";
	id: string;
	at: number;
	turn: string;
	rig: string | null;
	number: number | null;
	name: string | null;
	why: string;
	words: string | null;
};
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const clock = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

function factLabel(e: SeeEvent) {
	switch (e.event) {
		case "Interrupted":
			return "Interrupted by you";
		case "Cut":
			return "Cut off";
		case "Done":
			return "Done by you";
		case "Goal":
			return e.message ?? "Goal changed";
		default:
			return e.event;
	}
}
function WorkerJournal({
	workspace,
	id,
}: {
	workspace: Workspace;
	id: string;
}) {
	const [data, set] = useState<{
		snapshot: Snapshot;
		events: SeeEvent[];
	} | null>();
	const number = workspace.conversations.find((r) => r.key === id)?.number;
	useEffect(() => {
		let live = true;
		Promise.all([
			window.pages.journal(id),
			number ? window.pages.seeHistory(String(number)) : Promise.resolve([]),
		])
			.then(([snapshot, events]) => {
				if (live) set(events ? { snapshot, events } : null);
			})
			.catch(() => {
				if (live) set(null);
			});
		return () => {
			live = false;
		};
	}, [id, number]);
	return (
		<>
			<button
				type="button"
				onClick={() => {
					workspace.middle(id);
					workspace.journal(id, true);
				}}
			>
				Open worker journal
			</button>
			{data === null ? (
				<p>Worker journal unavailable</p>
			) : data ? (
				<Timeline workspace={workspace} {...data} />
			) : (
				<p>Reading…</p>
			)}
		</>
	);
}
function ActionLine({
	action,
	workspace,
	jump,
}: {
	action: Action;
	workspace: Workspace;
	jump?: (id: string) => void;
}) {
	const [expanded, set] = useState(false);
	const name =
		action.name || (action.number ? `Codex #${action.number}` : "you");
	return (
		<details
			className="work-action"
			onToggle={(e) => set(e.currentTarget.open)}
		>
			<summary>
				<time>{clock.format(action.at)}</time>
				{action.kind} {name} · {action.why}
			</summary>
			{expanded && (
				<div>
					{action.words !== null ? (
						<p>{action.words}</p>
					) : (
						action.rig && (
							<WorkerJournal workspace={workspace} id={action.rig} />
						)
					)}
					{jump && (
						<button type="button" onClick={() => jump(action.turn)}>
							Show in Chat
						</button>
					)}
				</div>
			)}
		</details>
	);
}
export function Timeline({
	workspace,
	snapshot,
	events,
	jump,
	controls,
}: {
	workspace: Workspace;
	snapshot?: Snapshot;
	events: SeeEvent[];
	jump?: (turn: string) => void;
	controls?: (entry: JournalEntry) => ReactNode;
}) {
	const timeline: {
		key: string;
		at: number | null;
		routine?: boolean;
		content: React.ReactNode;
	}[] = [];
	for (const action of snapshot?.actions ?? [])
		timeline.push({
			key: action.id,
			at: action.at,
			content: <ActionLine workspace={workspace} action={action} jump={jump} />,
		});
	for (const stretch of snapshot?.stretches ?? []) {
		const node = workspace.pages.find((p) => p.id === stretch.node);
		for (const [label, at, turn] of [
			["Left", stretch.ended, stretch.last],
			["On", stretch.opened, stretch.first],
		] as const) {
			if (at === null) continue;
			timeline.push({
				key: label + stretch.id,
				at,
				content: (
					<div className="work-event">
						<time title={new Date(at).toLocaleString()}>
							{clock.format(at)}
						</time>
						<button
							type="button"
							disabled={!node}
							onClick={() => workspace.select(stretch.node)}
						>
							{label} {node ? nameOf(node) : "deleted node"} #{stretch.node}
						</button>
						{!turn && <small>Turn unknown</small>}
						{turn && jump && (
							<button type="button" onClick={() => jump(turn)}>
								{label === "On" ? "First turn" : "Last turn"}
							</button>
						)}
					</div>
				),
			});
		}
	}
	for (const event of events) {
		const { turn } = event;
		const body = (
			<>
				<strong>{factLabel(event)}</strong>
				{event.event !== "Goal" && event.message && (
					<span className="closing">{event.message}</span>
				)}
			</>
		);
		const at = event.at * 1000;
		timeline.push({
			routine: ["Finished", "Done", "Undone", "Resumed"].includes(event.event),
			key: `event/${event.history}/${event.position ?? event.event}`,
			at,
			content: (
				<div className="see-event">
					<time title={new Date(at).toLocaleString()}>{clock.format(at)}</time>
					{turn && jump ? (
						<button
							type="button"
							onClick={() => jump(turn)}
							title="Show this turn in Chat"
						>
							{body}
						</button>
					) : (
						body
					)}
				</div>
			),
		});
	}
	for (const edit of snapshot?.edits ?? [])
		timeline.push({
			key: `edit/${edit.id}/${edit.revision}`,
			at: edit.time,
			content: <PageEdit edit={edit} />,
		});
	for (const entry of snapshot?.entries ?? []) {
		if (entry.body === null) continue;
		timeline.push({
			key: `note/${entry.to}`,
			at: entry.timestampMs,
			content: (
				<div className="journal-entry">
					<time title={new Date(entry.timestampMs).toLocaleString()}>
						{clock.format(entry.timestampMs)}
					</time>
					<span>
						<Icon name="page" />
					</span>
					<div>
						<p dir="auto">{entry.body}</p>
						{controls?.(entry)}
					</div>
				</div>
			),
		});
	}
	timeline.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
	const shown: typeof timeline = [];
	for (let i = 0; i < timeline.length; ) {
		const first = timeline[i];
		let end = i + 1;
		if (first.routine)
			while (
				timeline[end]?.routine &&
				day.format(timeline[end].at ?? 0) === day.format(first.at ?? 0)
			)
				end++;
		if (end - i < 4) shown.push(...timeline.slice(i, end));
		else
			shown.push({
				...first,
				key: `routine/${first.key}`,
				content: (
					<details className="routine">
						<summary>{end - i} routine updates</summary>
						{timeline.slice(i, end).map((item) => (
							<div key={item.key}>{item.content}</div>
						))}
					</details>
				),
			});
		i = end;
	}
	return (
		<>
			{snapshot && !timeline.length && (
				<p>
					No bookkeeping entries yet. Generate an entry to review completed
					turns. Routine updates may stay quiet.
				</p>
			)}
			{shown.map(({ key, at, content }, i) => {
				const previous = shown[i - 1]?.at;
				return (
					<div key={key}>
						{at !== null &&
							(previous == null || day.format(previous) !== day.format(at)) && (
								<h3>{day.format(at)}</h3>
							)}
						{content}
					</div>
				);
			})}
		</>
	);
}
