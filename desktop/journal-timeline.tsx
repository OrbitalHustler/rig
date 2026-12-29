import { type ReactNode, useEffect, useState } from "react";
import type { SeeEvent } from "./dashboard/contract";
import { date as day, Stamp } from "./date";
import { Icon } from "./icon";
import type { JournalEntry, Snapshot } from "./journal";
import { PageEdit } from "./page-history";
import { Reference } from "./reference";
import { Summary } from "./summary";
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
	const id = action.rig;
	return (
		<div className="work-line">
			<details
				className="work-action"
				onToggle={(e) => set(e.currentTarget.open)}
			>
				<Summary>
					<Stamp at={action.at} mode="clock" />
					<span className="action-name">
						{action.kind}{" "}
						{action.number !== null ? <Reference chat={action} /> : "you"} ·{" "}
						{action.why}
					</span>
				</Summary>
				{expanded && (
					<div>
						{action.words !== null ? (
							<p>{action.words}</p>
						) : (
							id && <WorkerJournal workspace={workspace} id={id} />
						)}
					</div>
				)}
			</details>
			<span className="action-tools">
				{id && action.kind !== "Told" && (
					<button
						type="button"
						title="Open worker journal"
						aria-label="Open worker journal"
						onClick={() => {
							workspace.middle(id);
							workspace.journal(id, true);
						}}
					>
						<Icon name="page" />
					</button>
				)}
				{jump && (
					<button
						type="button"
						title="Show in Chat"
						aria-label="Show in Chat"
						onClick={() => jump(action.turn)}
					>
						<Icon name="chat" />
					</button>
				)}
			</span>
		</div>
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
	jump?: (turn: string, item?: string) => void;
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
		for (const [label, at, turn, item] of [
			["Left", stretch.ended, stretch.last, stretch.lastItem],
			["On", stretch.opened, stretch.first, stretch.firstItem],
		] as const) {
			if (at === null) continue;
			const go = turn && jump ? () => jump(turn, item ?? undefined) : undefined;
			const content = (
				<>
					<Stamp at={at} mode="clock" />
					{label}{" "}
					<Reference
						node={{
							id: stretch.node,
							title: node ? nameOf(node) : "deleted node",
						}}
					/>
				</>
			);
			const departure = label === "Left" ? stretch.id : undefined;
			timeline.push({
				key: label + stretch.id,
				at,
				content: go ? (
					<button
						type="button"
						className="work-event"
						data-departure={departure}
						onClick={go}
						title={stretch.reason || "Show this turn in Chat"}
					>
						{content}
					</button>
				) : (
					<div
						tabIndex={-1}
						className="work-event"
						data-departure={departure}
						title={
							turn
								? "Open this conversation’s journal to see the turn"
								: "Rig has no recorded turn for this change"
						}
					>
						{content}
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
					<Stamp at={at} mode="clock" />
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
					<Stamp at={entry.timestampMs} mode="clock" />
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
						<Summary>{end - i} routine updates</Summary>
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
								<h3>
									<Stamp at={at} mode="day" />
								</h3>
							)}
						{content}
					</div>
				);
			})}
		</>
	);
}
