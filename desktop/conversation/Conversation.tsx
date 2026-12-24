import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Badge } from "../dashboard/Badge";
import { reasonText, WaitingFor } from "../dashboard/TeamCard";
import { Tip } from "../dashboard/Tip";
import { Icon } from "../icon";
import { Marks } from "../marks";
import type { Moment } from "../questions/contract";
import { Inbox } from "../questions/Inbox";
import { type Controls, Panel } from "../questions/Panel";
import type { Item, ReaderProps, Step, Turn } from "./contract";
import { peer } from "./contract";
import { age, Message, Time } from "./Message";
import { Work } from "./Work";
import "../dashboard/dashboard.css";
import "./reader.css";
import { Composer, Delivery } from "../writing/Composer";

type Entry =
	| Exclude<Item, Step>
	| { kind: "work"; id: string; steps: (Item & Step)[] };
type Run = {
	voice: "user" | "agent" | "notice" | { id: string };
	entries: Entry[];
};
function runs(turn: Turn) {
	const groups: Run[] = [];
	for (const item of turn.items) {
		const voice =
			item.kind === "attempt"
				? "user"
				: item.kind === "message"
					? item.from
					: item.kind === "notice" || item.kind === "asked"
						? "notice"
						: "agent";
		const last = groups.at(-1);
		const same =
			typeof voice === "string"
				? last?.voice === voice
				: typeof last?.voice === "object" && last.voice.id === voice.id;
		const run: Run = same && last ? last : { voice, entries: [] };
		if (run !== last) groups.push(run);
		const previous = run.entries.at(-1);
		if (item.kind !== "step") run.entries.push(item);
		else if (previous?.kind === "work") previous.steps.push(item);
		else run.entries.push({ kind: "work", id: item.id, steps: [item] });
	}
	return groups;
}
export type ReadingPlace = { entry: string; offset: number };
type Embedded = {
	places: Map<string, ReadingPlace>;
	header: React.ReactNode;
	hidden: boolean;
	middle: boolean;
	outgoing: React.ReactNode;
	turn?: string;
	found: () => void;
	target?: string;
	reached: () => void;
	empty: string;
};
type Content = { syncPosition: () => void } & Pick<
	ReaderProps,
	"writing" | "conversation" | "now" | "links" | "open" | "detail"
>;
const Transcript = memo(function Transcript({
	syncPosition,
	writing,
	turn,
	conversation,
	now,
	links,
	detail,
	open,
}: Content & { turn: Turn }) {
	return runs(turn).map(({ voice, entries }) => {
		const person =
			typeof voice === "object"
				? peer(links, voice.id)
				: voice === "agent"
					? conversation
					: null;
		let previous = "";
		return (
			<div
				key={entries[0].id}
				className="read-run"
				data-speaker={typeof voice === "string" ? voice : "peer"}
			>
				{person && (
					<div>
						<Badge row={person} />
					</div>
				)}
				<div className="read-entries">
					{entries.map((entry, i) => {
						const current =
							entry.kind === "work" || entry.kind === "attempt"
								? ""
								: age(now, entry.atMs);
						const label = current === previous ? "" : current;
						if (current) previous = current;
						return (
							<div
								className="read-entry"
								key={entry.id}
								data-turn={turn.id}
								data-entry={JSON.stringify([turn.id, entry.id])}
								data-moment={entry.id}
							>
								{entry.kind === "work" ? (
									<Work
										syncPosition={syncPosition}
										turn={turn.id}
										steps={entry.steps}
										detail={detail}
										open={open}
									/>
								) : entry.kind === "asked" ? (
									<div className="read-note">
										<Time at={entry.atMs} label={label} />
										<details className="read-work">
											<summary className="work-toggle">
												<Icon name="chevron" />
												Asked {entry.questions.length} questions
											</summary>
											<ol>
												{entry.questions.map((q) => (
													<li
														key={q.moment}
														className="read-entry"
														data-moment={q.moment}
													>
														{q.text}
													</li>
												))}
											</ol>
										</details>
									</div>
								) : entry.kind === "attempt" ? (
									writing ? (
										<Delivery
											conversation={conversation}
											writing={writing}
											attempt={entry}
										/>
									) : (
										<div>{entry.text}</div>
									)
								) : entry.kind === "message" ? (
									<>
										{!entry.cards &&
											(entry.source === "Command" ||
												entry.source === "Wake") && (
												<div className="read-by">
													{entry.source === "Command"
														? "From a command"
														: "Woken by Rig"}
												</div>
											)}
										<Message
											item={entry}
											label={label}
											first={!i}
											links={links}
											open={open}
										/>
									</>
								) : (
									<div className="read-note" data-error={entry.error}>
										<Time at={entry.atMs} label={label} />
										{entry.text}
									</div>
								)}
							</div>
						);
					})}
				</div>
			</div>
		);
	});
});
export function Conversation({
	panel,
	conversation,
	now,
	turns,
	cards,
	writing,
	earlier,
	open,
	links,
	detail,
}: ReaderProps & { panel?: Embedded }) {
	const log = useRef<HTMLElement>(null);
	const follow = useRef(true);
	const [away, setAway] = useState(false);
	const anchor = useRef<{ element: Element; top: number } | null>(null);

	const first = turns[0]?.id;
	const places = panel?.places;
	const id = conversation.id;
	const returning = useRef(places?.get(id));
	const attempted = useRef<string>(undefined);
	const latest = useCallback(() => {
		const el = log.current;
		if (el) el.scrollTop = el.scrollHeight;
		follow.current = true;
		setAway(false);
	}, []);
	const syncPosition = useCallback(() => {
		const el = log.current;
		if (!el) return;
		follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 3;
		setAway(!follow.current);
		if (!follow.current && el.clientHeight) {
			const top = el.getBoundingClientRect().top;
			const entry = Array.from(el.querySelectorAll(".read-entry")).find(
				(node) => node.getBoundingClientRect().bottom > top,
			);
			anchor.current = entry
				? { element: entry, top: entry.getBoundingClientRect().top }
				: null;
		} else anchor.current = null;
		if (places && el.clientHeight && !returning.current) {
			const key = anchor.current?.element.getAttribute("data-entry");
			if (key && anchor.current)
				places.set(id, {
					entry: key,
					offset: anchor.current.top - el.getBoundingClientRect().top,
				});
			else places.delete(id);
		}
	}, [places, id]);
	const load = useCallback(() => earlier?.(), [earlier]);
	// Changing width reflows the visible entry.
	const layout = panel?.hidden ? null : panel?.middle ? "middle" : "panel";
	useLayoutEffect(() => {
		if (!first || !layout || follow.current) return;
		const point = anchor.current;
		if (point?.element.isConnected && log.current)
			log.current.scrollTop +=
				point.element.getBoundingClientRect().top - point.top;
	}, [first, layout]);
	useLayoutEffect(() => {
		if (panel?.hidden) return;
		if (panel?.turn) {
			const entries = log.current?.querySelectorAll<HTMLElement>(
				`[data-turn="${CSS.escape(panel.turn)}"]`,
			);
			const last = entries?.[entries.length - 1];
			if (last) {
				returning.current = undefined;
				last.tabIndex = -1;
				last.focus({ preventScroll: true });
				last.scrollIntoView({ block: "center" });
				syncPosition();
				panel.found();
				return;
			}
		}
		const receipt =
			panel?.target &&
			log.current?.querySelector<HTMLElement>(
				`[data-attempt="${CSS.escape(panel.target)}"]`,
			);
		if (receipt) {
			returning.current = undefined;
			receipt.scrollIntoView({ block: "center" });
			syncPosition();
			panel?.reached();
			return;
		}
		const place = returning.current;
		if (place && first && log.current) {
			const entry = log.current.querySelector<HTMLElement>(
				`[data-entry="${CSS.escape(place.entry)}"]`,
			);
			if (!entry && earlier) {
				if (attempted.current !== first) {
					attempted.current = first;
					load();
				}
				return;
			}
			returning.current = undefined;
			if (entry) {
				log.current.scrollTop +=
					entry.getBoundingClientRect().top -
					log.current.getBoundingClientRect().top -
					place.offset;
				syncPosition();
				return;
			}
		}
		if ((turns.length || panel) && follow.current) latest();
	}, [turns, first, earlier, load, latest, panel, syncPosition]);
	const { reason, name, since, watch } = conversation;
	const [inbox, setInbox] = useState(false);
	const [target, reveal] = useState<Moment | null>(null);
	const controls: Controls = {
		disabled: watch !== "current" || writing?.work?.kind === "stopping",
		act: (action) => cards?.act(conversation.id, action),
		show: (at) => {
			chat();
			reveal(at);
		},
	};
	useLayoutEffect(() => {
		if (!target) return;
		const item = log.current?.querySelector<HTMLElement>(
			`[data-moment="${CSS.escape(target)}"]`,
		);
		if (!item && turns.length && earlier) {
			load();
			return;
		}
		if (item) {
			const batch = item.closest("details");
			if (batch) batch.open = true;
			item.tabIndex = -1;
			item.focus({ preventScroll: true });
			item.scrollIntoView({ block: "center" });
			syncPosition();
			reveal(null);
		} else reveal(null);
	}, [target, turns, earlier, load, syncPosition]);
	function chat() {
		const edit = cards?.inbox.find((c) => c.editing);
		if (edit) controls.act({ kind: "cancel", id: edit.id });
		setInbox(false);
	}

	return (
		<div className="reader">
			{panel ? (
				panel.header
			) : (
				<div className="read-header">
					<Badge row={conversation} />
					<div>
						<h1>
							{name}
							<Marks
								target={{ kind: "conversation", id: conversation.id, name }}
							/>
						</h1>
						<WaitingFor row={conversation} open={open} links={links} />
						<div className="read-status">
							{conversation.questions ? (
								<>
									<span>{conversation.activity}</span>
									<span className="read-alert">{reasonText(conversation)}</span>
								</>
							) : (
								reason
							)}{" "}
							{since !== null && (
								<Time at={since * 1000} label={age(now, since * 1000)} />
							)}
							{watch !== "current" && (
								<span role="status">
									{watch === "catching up" ? "Catching up" : "Not watching"}
								</span>
							)}
						</div>
					</div>
				</div>
			)}
			{cards && (
				<div className="card-tabs">
					<button type="button" aria-pressed={!inbox} onClick={chat}>
						Chat
					</button>
					<button
						type="button"
						aria-pressed={inbox}
						onClick={() => setInbox(true)}
					>
						Inbox <span>{cards.inbox.filter((m) => !m.closed).length}</span>
					</button>
				</div>
			)}
			<div className="read-viewport" hidden={inbox || panel?.hidden}>
				<section
					className="read-log history"
					aria-label="Messages"
					ref={log}
					onScroll={(e) => {
						if (panel?.hidden) return;
						syncPosition();
						if (!follow.current && e.currentTarget.scrollTop < 100) load();
					}}
				>
					{earlier && (
						<button type="button" className="read-earlier" onClick={load}>
							Load earlier messages
						</button>
					)}
					{!turns.length && (
						<p className="read-note">{panel?.empty ?? "No messages yet"}</p>
					)}
					{turns.map((turn) => (
						<Transcript
							syncPosition={syncPosition}
							key={turn.id}
							turn={turn}
							writing={writing}
							conversation={conversation}
							now={now}
							links={links}
							open={open}
							detail={detail}
						/>
					))}
					{panel?.outgoing}
				</section>
				{away && (
					<button type="button" className="read-latest" onClick={latest}>
						↓ Latest
					</button>
				)}
			</div>
			{cards && inbox && <Inbox mail={cards.inbox} now={now} {...controls} />}
			{cards && cards.retained.length > 0 && (
				<div className="card-warning retained" role="status">
					{cards.retained.join("\n\n")}
				</div>
			)}
			{cards?.warning && (
				<div className="card-warning" role="status">
					{cards.warning}
				</div>
			)}
			{cards && !inbox && <Panel groups={cards.groups} {...controls} />}
			{writing && (
				<Composer
					key={conversation.id}
					conversation={conversation}
					writing={writing}
				/>
			)}
			<Tip />
		</div>
	);
}
