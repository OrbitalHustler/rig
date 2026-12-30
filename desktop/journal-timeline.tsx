import { type ReactNode, useEffect, useState } from "react";
import type { SeeEvent } from "./dashboard/contract";
import { date as day, Stamp } from "./date";
import { Icon } from "./icon";
import type { JournalEntry, Snapshot } from "./journal";
import {
	type JournalMessage,
	messageGroups,
	type Position,
} from "./journal-messages";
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
				<Timeline rows={journalRows({ workspace, ...data })} />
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
						{action.number !== null ? <Reference chat={action} /> : "you"}
						<span className="action-description">{action.why}</span>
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
export type View = "Story" | "Actions" | "Messages";
type Row = {
	key: string;
	at: number | null;
	text: string;
	target?: Position;
	routine?: boolean;
	reply?: boolean;
	child?: boolean;
	selected?: boolean;
	count?: number;
	content: ReactNode;
};

function Card({
	title,
	body,
	at,
	go,
}: {
	title: string;
	body: string;
	at: number | null;
	go?: () => void;
}) {
	const content = (
		<>
			{at !== null && <Stamp at={at} mode="clock" />}
			<b dir="auto">{title}</b>
			<span dir="auto">{body}</span>
		</>
	);
	return go ? (
		<button type="button" className="journal-card" onClick={go}>
			{content}
		</button>
	) : (
		<div className="journal-card">{content}</div>
	);
}

function heading(at: number) {
	const today = new Date();
	if (day.format(today) === day.format(at)) return "Today";
	today.setDate(today.getDate() - 1);
	return day.format(today) === day.format(at) ? "Yesterday" : day.format(at);
}

export function journalRows({
	workspace,
	snapshot,
	events,
	jump,
	controls,
	view,
	query = "",
	messages = [],
	replies = true,
	expanded,
	toggle,
	current,
	agent = "Codex",
}: {
	workspace: Workspace;
	snapshot?: Snapshot;
	events: SeeEvent[];
	jump?: (turn: string, item?: string) => void;
	controls?: (entry: JournalEntry) => ReactNode;
	view?: View;
	query?: string;
	messages?: JournalMessage[];
	replies?: boolean;
	expanded?: Set<string>;
	toggle?: (key: string) => void;
	current?: Position;
	agent?: string;
}) {
	const timeline: Row[] = [];
	if (view === "Messages") {
		for (const group of messageGroups(messages, replies, !!query)) {
			const first = group[0];
			const key = JSON.stringify([first.turn, first.item]);
			if (group.length > 1) {
				const open = expanded?.has(key) ?? false;
				timeline.push({
					key: `group/${key}`,
					at: first.at,
					text: agent,
					reply: true,
					count: open ? 0 : group.length,
					target: open
						? undefined
						: group.find(
								(m) =>
									m.turn === current?.turn &&
									(!current.item || m.item === current.item),
							),
					content: (
						<button
							type="button"
							className="journal-fold"
							aria-expanded={open}
							onClick={() => toggle?.(key)}
						>
							<Icon name="chevron" />
							{agent} · {group.length} messages
						</button>
					),
				});
				if (!open) continue;
			}
			group.forEach((message, i) => {
				const title = message.user
					? "You"
					: group.length === 1
						? agent
						: `${agent} · ${i + 1}`;
				timeline.push({
					key: JSON.stringify([message.turn, message.item]),
					at: message.at,
					target: message,
					reply: !message.user,
					child: group.length > 1,
					text: `${title} ${message.text}`,
					content: (
						<Card
							title={title}
							body={message.text}
							at={message.at}
							go={() => jump?.(message.turn, message.item)}
						/>
					),
				});
			});
		}
	}
	if (!view || view === "Actions") {
		for (const action of snapshot?.actions ?? [])
			timeline.push({
				key: action.id,
				target: { turn: action.turn },
				text: [
					action.kind,
					action.name ?? "you",
					action.number,
					action.why,
					action.words,
				].join(" "),
				at: action.at,
				content: (
					<ActionLine workspace={workspace} action={action} jump={jump} />
				),
			});
		for (const stretch of snapshot?.stretches ?? []) {
			const node = workspace.pages.find((p) => p.id === stretch.node);
			for (const [label, at, turn, item] of [
				["Left", stretch.ended, stretch.last, stretch.lastItem],
				["On", stretch.opened, stretch.first, stretch.firstItem],
			] as const) {
				if (at === null) continue;
				const go =
					turn && jump ? () => jump(turn, item ?? undefined) : undefined;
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
					target: turn ? { turn, item: item ?? undefined } : undefined,
					text: [
						label,
						node ? nameOf(node) : "deleted node",
						stretch.node,
						stretch.reason,
					].join(" "),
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
		for (const event of events.toReversed()) {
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
				target: turn ? { turn } : undefined,
				text: [factLabel(event), event.message].join(" "),
				routine: ["Finished", "Done", "Undone", "Resumed"].includes(
					event.event,
				),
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
				text: [
					"Edited",
					edit.title || "Untitled",
					edit.id,
					edit.reason,
					edit.author,
					`v${edit.revision}`,
				].join(" "),
				content: <PageEdit edit={edit} />,
			});
	}
	if (!view || view === "Story") {
		for (const story of snapshot?.stories ?? []) {
			timeline.push({
				key: `story/${JSON.stringify([story.turn, story.item])}`,
				at: story.at,
				target: story,
				text: `${story.title} ${story.body}`,
				content: (
					<Card
						title={story.title}
						body={story.body}
						at={story.at}
						go={jump ? () => jump(story.turn, story.item) : undefined}
					/>
				),
			});
		}
		for (const entry of snapshot?.entries ?? []) {
			if (entry.body === null) continue;
			timeline.push({
				key: `note/${entry.to}`,
				at: entry.timestampMs,
				target: { turn: entry.lastTurnId },
				text: entry.body,
				content: (
					<div className="journal-entry">
						<Stamp at={entry.timestampMs} mode="clock" />
						<div>
							<p dir="auto">{entry.body}</p>
							{controls?.(entry)}
						</div>
					</div>
				),
			});
		}
	}
	if (view !== "Messages") timeline.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
	const rows = query
		? timeline.filter((row) =>
				[row.text, row.at === null ? "" : heading(row.at)]
					.join(" ")
					.toLowerCase()
					.includes(query),
			)
		: timeline;
	if (current) {
		const match =
			rows.find(
				(row) =>
					row.target?.turn === current.turn && row.target.item === current.item,
			) ??
			rows.find(
				(row) =>
					row.target?.turn === current.turn &&
					(view === "Story" || !current.item || !row.target.item),
			);
		if (match) match.selected = true;
	}
	if (view === "Messages" || view === "Story" || query) return rows;
	const shown: Row[] = [];
	for (let i = 0; i < rows.length; ) {
		const first = rows[i];
		let end = i + 1;
		if (first.routine)
			while (
				rows[end]?.routine &&
				day.format(rows[end].at ?? 0) === day.format(first.at ?? 0)
			)
				end++;
		const run = rows.slice(i, end);
		if (run.length < 4) shown.push(...run);
		else
			shown.push({
				...first,
				key: `routine/${first.key}`,
				count: run.length,
				selected: run.some((row) => row.selected),
				content: (
					<details className="routine">
						<Summary>{run.length} routine updates</Summary>
						{run.map((row) => (
							<div key={row.key}>{row.content}</div>
						))}
					</details>
				),
			});
		i = end;
	}
	return shown;
}

export function Timeline({ rows }: { rows: Row[] }) {
	return (
		<>
			{rows.map(({ key, at, content, reply, child, selected }, i) => {
				const previous = rows[i - 1]?.at;
				const date =
					at !== null &&
					(previous == null || day.format(previous) !== day.format(at));
				return (
					<div key={key} className="journal-block">
						{date && <h3>{heading(at)}</h3>}
						<div
							className={`journal-row${reply ? " reply" : ""}${child ? " child" : ""}`}
							aria-current={selected}
						>
							{content}
						</div>
					</div>
				);
			})}
		</>
	);
}
