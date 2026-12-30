import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Badge } from "../dashboard/Badge";
import { reasonText, WaitingFor } from "../dashboard/TeamCard";
import { Tip } from "../dashboard/Tip";
import { Marks } from "../marks";
import type { Moment } from "../questions/contract";
import { Inbox } from "../questions/Inbox";
import { type Controls, Panel } from "../questions/Panel";
import { Summary } from "../summary";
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
	key: string;
	voice: "user" | "agent" | "notice" | { id: string };
	entries: Entry[];
};
function presentationKey(item: Item | Entry) {
	return item.kind === "message" ? (item.presentationKey ?? item.id) : item.id;
}
function runs(turn: Turn, pivot: string) {
	// Key each run and folded list by the end closest to the first
	// displayed item, so it stays mounted as either side grows.
	let before = turn.items.some((i) => i.id === pivot);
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
		const run: Run =
			same && last ? last : { key: presentationKey(item), voice, entries: [] };
		if (run !== last) groups.push(run);
		if (before) run.key = presentationKey(item);
		const previous = run.entries.at(-1);
		if (item.kind !== "step") run.entries.push(item);
		else if (previous?.kind === "work") {
			previous.steps.push(item);
			if (before) previous.id = item.id;
		} else run.entries.push({ kind: "work", id: item.id, steps: [item] });
		if (item.id === pivot) before = false;
	}
	return groups;
}
export type ReadingPlace = {
	entry: string;
	offset: number;
	stepOffset?: number;
};
type Embedded = {
	head?: number;
	pending?: "earlier" | "later" | "latest";
	failed?: Partial<Record<"earlier" | "later", boolean>>;
	seeking: boolean;
	later?: () => void;
	latest: () => void;
	places: Map<string, ReadingPlace>;
	header: React.ReactNode;
	hidden: boolean;
	middle: boolean;
	outgoing: React.ReactNode;
	turn?: string;
	item?: string;
	found: () => void;
	target?: string;
	reached: () => void;
	empty: string;
};
type Content = {
	reveal?: string;
	earlier?: () => void;
	later?: () => void;
	syncPosition: () => void;
	place?: ReadingPlace;
} & Pick<
	ReaderProps,
	"writing" | "conversation" | "now" | "links" | "open" | "detail"
>;
const Transcript = memo(function Transcript({
	reveal,
	earlier,
	later,
	place,
	syncPosition,
	writing,
	turn,
	conversation,
	now,
	links,
	detail,
	open,
}: Content & { turn: Turn }) {
	const [savedTurn, saved] = place ? JSON.parse(place.entry) : [];
	const [pivot] = useState(turn.items[0]?.id);
	return runs(turn, pivot).map(({ key: runKey, voice, entries }) => {
		const person =
			typeof voice === "object"
				? peer(links, voice.id)
				: voice === "agent"
					? conversation
					: null;
		let previous = "";
		return (
			<div
				key={runKey}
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
						const restore =
							entry.kind === "work" &&
							turn.id === savedTurn &&
							entry.steps.some((s) => s.id === saved);
						const key = restore ? saved : entry.id;
						return (
							<div
								className="read-entry"
								key={presentationKey(entry)}
								data-turn={turn.id}
								data-entry={
									entry.kind === "attempt" ||
									!entry.id ||
									(entry.kind === "message" && entry.transfer)
										? undefined
										: JSON.stringify([turn.id, key])
								}
								data-moment={
									entry.kind === "work" &&
									entry.steps.some((step) => step.id === reveal)
										? reveal
										: entry.id
								}
							>
								{entry.kind === "work" ? (
									<Work
										reveal={
											entry.steps.some((step) => step.id === reveal)
												? reveal
												: undefined
										}
										earlier={
											entry.steps[0] === turn.items[0] ? earlier : undefined
										}
										later={
											entry.steps.at(-1) === turn.items.at(-1)
												? later
												: undefined
										}
										initial={
											restore && place?.stepOffset !== undefined
												? { id: saved, offset: place.stepOffset }
												: undefined
										}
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
											<Summary className="work-toggle">
												Asked {entry.questions.length} questions
											</Summary>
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

	const first = turns.length
		? JSON.stringify([turns[0].id, turns[0].items[0]?.id])
		: undefined;
	const places = panel?.places;
	const id = conversation.id;
	const returning = useRef(places?.get(id));
	const later = panel?.later;
	const head = useRef(panel?.head);
	const glide = useRef<number | null>(null);
	const lastItem = turns.at(-1)?.items.at(-1);
	const streaming = lastItem?.kind === "message" && !!lastItem.writing;
	// The paced message grows between provider events. Follow those layout
	// changes only while pinned. A manual scroll immediately takes priority.
	useLayoutEffect(() => {
		const el = log.current;
		if (!el || later || panel?.hidden || !el.firstElementChild) return;
		let frame = 0;
		let previous = 0;
		const advance = (now: number) => {
			frame = 0;
			if (!follow.current || glide.current !== el.scrollTop) {
				glide.current = null;
				return;
			}
			const distance = el.scrollHeight - el.clientHeight - el.scrollTop;
			const dt = now - previous;
			previous = now;
			if (
				distance <= 2 ||
				dt > 200 ||
				matchMedia("(prefers-reduced-motion: reduce)").matches
			) {
				el.scrollTop = el.scrollHeight;
				// The final scroll event can arrive after another line has wrapped.
				glide.current = el.scrollTop;
				return;
			}
			el.scrollTop += Math.max(1, distance * (1 - Math.exp(-dt / 70)));
			glide.current = el.scrollTop;
			frame = requestAnimationFrame(advance);
		};
		const resize = new ResizeObserver(() => {
			if (!streaming && !el.querySelector(".read-ink")) return;
			if (
				!follow.current ||
				frame ||
				el.scrollHeight - el.clientHeight <= el.scrollTop
			)
				return;
			glide.current = el.scrollTop;
			previous = performance.now();
			frame = requestAnimationFrame(advance);
		});
		resize.observe(el);
		resize.observe(el.firstElementChild);
		return () => {
			resize.disconnect();
			cancelAnimationFrame(frame);
			glide.current = null;
		};
	}, [streaming, panel?.hidden, later]);
	const latest = useCallback(() => {
		const el = log.current;
		if (el) el.scrollTop = el.scrollHeight;
		follow.current = true;
		setAway(false);
	}, []);
	const syncPosition = useCallback(() => {
		const el = log.current;
		if (!el) return;
		glide.current = null;
		const top = el.getBoundingClientRect().top;
		const list = Array.from(
			el.querySelectorAll<HTMLElement>(".work-scroll[data-list]"),
		).find(
			(l) =>
				l.getBoundingClientRect().bottom > top &&
				l.getBoundingClientRect().top < top + el.clientHeight,
		);
		const step =
			list &&
			Array.from(list.querySelectorAll<HTMLElement>("[data-step]")).find(
				(s) =>
					s.getBoundingClientRect().bottom > list.getBoundingClientRect().top,
			);
		follow.current =
			!step && !later && el.scrollHeight - el.scrollTop - el.clientHeight < 3;
		setAway(!follow.current);
		if (!follow.current && el.clientHeight) {
			const entry =
				step?.closest(".read-entry") ??
				Array.from(el.querySelectorAll(".read-entry[data-entry]")).find(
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
					entry: step
						? JSON.stringify([
								anchor.current.element.getAttribute("data-turn"),
								step.dataset.step,
							])
						: key,
					stepOffset:
						step && list
							? step.getBoundingClientRect().top -
								list.getBoundingClientRect().top
							: undefined,
					offset: anchor.current.top - el.getBoundingClientRect().top,
				});
			else places.delete(id);
		}
	}, [places, id, later]);

	// Keep automatic page loads and live tail following suspended while moving
	// to a source. A new page can otherwise replace the target mid-scroll.
	const [landing, land] = useState<HTMLElement>();
	useLayoutEffect(() => {
		const box = log.current;
		if (!landing || !box) return;
		const start = box.scrollTop;
		const began = performance.now();
		let frame = 0;
		const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
		function finish() {
			land(undefined);
			syncPosition();
		}
		const move = (now: number) => {
			if (!box.contains(landing)) return finish();
			const entry = landing.getBoundingClientRect();
			const offset =
				entry.top -
				box.getBoundingClientRect().top -
				Math.max(8, (box.clientHeight - entry.height) / 2);
			const progress = reduced
				? 1
				: Math.min(1, Math.max(0, now - began) / 260);
			box.scrollTop =
				start + (box.scrollTop + offset - start) * (1 - (1 - progress) ** 3);
			if (progress < 1) frame = requestAnimationFrame(move);
			else finish();
		};
		const stop = () => {
			cancelAnimationFrame(frame);
			finish();
		};
		const cancel = new AbortController();
		for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
			box.addEventListener(event, stop, {
				signal: cancel.signal,
				passive: true,
			});
		frame = requestAnimationFrame(move);
		return () => {
			cancelAnimationFrame(frame);
			cancel.abort();
		};
	}, [landing, syncPosition]);
	// Changing width reflows the visible entry.
	const layout = panel?.hidden ? null : panel?.middle ? "middle" : "panel";
	useLayoutEffect(() => {
		if (!first || !layout || follow.current || landing) return;
		const point = anchor.current;
		if (point && log.current) {
			const key = places?.get(id)?.entry;
			const element = point.element.isConnected
				? point.element
				: key && log.current.querySelector(`[data-entry="${CSS.escape(key)}"]`);
			if (element) {
				point.element = element;
				log.current.scrollTop +=
					element.getBoundingClientRect().top - point.top;
			}
		}
	}, [first, layout, places, id, landing]);
	useLayoutEffect(() => {
		if (panel?.hidden) return;
		if (head.current !== panel?.head) {
			head.current = panel?.head;
			returning.current = undefined;
			places?.delete(id);
			latest();
		}
		if (panel?.turn) {
			const entries = log.current?.querySelectorAll<HTMLElement>(
				`[data-turn="${CSS.escape(panel.turn)}"]`,
			);
			const match = panel.item
				? Array.from(entries ?? []).find((e) => e.dataset.moment === panel.item)
				: entries?.[entries.length - 1];
			// Several letters can share one provider message. Keep its durable
			// anchor, but reveal the specific letter that was followed.
			// Stops identify a turn. Its closing reply precedes our reverse link.
			const reply = match?.querySelector(".read-transfer[data-report]")
				? Array.from(entries ?? []).findLast((el) =>
						el.querySelector('.read-message[data-voice="agent"]'),
					)
				: undefined;
			const last =
				reply ??
				match?.querySelector<HTMLElement>(".read-transfer[data-picked]") ??
				match;
			if (last) {
				returning.current = undefined;
				if (last.tabIndex < 0) last.tabIndex = -1;
				last.focus({ preventScroll: true });
				follow.current = false;
				glide.current = null;
				const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
				land(last);
				if (!reduced)
					last.animate(
						[
							{ backgroundColor: "#85b7ff2b" },
							{ backgroundColor: "transparent" },
						],
						{ duration: 1450, delay: 280 },
					);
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
			if (entry) {
				// A run of commands can fold a whole page into one line. Keep
				// the original anchor until there is room for its pixel offset.
				const el = log.current;
				const target =
					el.scrollTop +
					entry.getBoundingClientRect().top -
					el.getBoundingClientRect().top -
					place.offset;
				if (target > el.scrollHeight - el.clientHeight + 1 && later) {
					if (!panel?.failed?.later) later();
					return;
				}
				returning.current = undefined;
				el.scrollTop = target;
				syncPosition();
				return;
			}
			returning.current = undefined;
		}
		if (
			(turns.length || panel) &&
			follow.current &&
			!later &&
			glide.current === null
		)
			latest();
	}, [turns, first, later, latest, panel, syncPosition, places, id]);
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
		if (!item && turns.length && earlier && !panel?.failed?.earlier) {
			earlier();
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
	}, [target, turns, earlier, panel?.failed?.earlier, syncPosition]);
	const blocked = !!(
		landing ||
		inbox ||
		panel?.hidden ||
		panel?.seeking ||
		panel?.pending ||
		target
	);
	const up = !panel?.failed?.earlier ? earlier : undefined;
	const down = !panel?.failed?.later ? later : undefined;
	useLayoutEffect(() => {
		const el = log.current;
		if (!el || !turns.length || blocked || (!up && !down)) return;
		let frame = 0;
		function check() {
			frame = 0;
			if (!el?.clientHeight) return;
			// An open list at the boundary has its own scrollable buffer.
			const distance = (side: "earlier" | "later") => {
				const list = el.querySelector<HTMLElement>(`[data-list][data-${side}]`);
				const space = (box: HTMLElement) =>
					(side === "earlier"
						? box.scrollTop
						: box.scrollHeight - box.clientHeight - box.scrollTop) /
					box.clientHeight;
				return Math.max(space(el), list ? space(list) : 0);
			};
			const above = up ? distance("earlier") : Infinity;
			const below = down ? distance("later") : Infinity;
			if (above < 2 && above <= below) {
				// Home can reach the edge again before its scroll event fires.
				if (!returning.current) syncPosition();
				up?.();
			} else if (below < 2) down?.();
		}
		function schedule() {
			if (!frame) frame = requestAnimationFrame(check);
		}
		// A new observer reports once even if the page folded to zero extra
		// height. Its frame runs after the first paint.
		const observer = new ResizeObserver(schedule);
		observer.observe(el);
		if (el.firstElementChild) observer.observe(el.firstElementChild);
		el.addEventListener("scroll", schedule, true);
		// A filter changes the rows in a fixed-height command list.
		el.addEventListener("click", schedule, true);
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
			el.removeEventListener("scroll", schedule, true);
			el.removeEventListener("click", schedule, true);
		};
	}, [blocked, up, down, turns, syncPosition]);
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
					data-streaming={streaming && !away}
					aria-label="Messages"
					ref={log}
					data-earlier={earlier ? "" : undefined}
					onScroll={(e) => {
						if (!landing && glide.current !== e.currentTarget.scrollTop)
							syncPosition();
					}}
				>
					<div className="read-content">
						{!turns.length && (
							<p className="read-note">{panel?.empty ?? "No messages yet"}</p>
						)}
						{turns.map((turn) => (
							<Transcript
								reveal={panel?.turn === turn.id ? panel.item : undefined}
								earlier={turn === turns[0] ? earlier : undefined}
								later={turn === turns.at(-1) ? later : undefined}
								place={places?.get(id)}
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
						{panel?.outgoing && (
							<div className="read-run read-pending">
								<div className="read-entries">{panel.outgoing}</div>
							</div>
						)}
					</div>
				</section>
				{(["earlier", "later"] as const).map((edge) => {
					const retry = edge === "earlier" ? earlier : later;
					if (!retry) return null;
					return panel?.failed?.[edge] ? (
						<div key={edge} className="read-edge" data-side={edge}>
							Couldn’t read {edge} messages.{" "}
							<button type="button" onClick={retry}>
								Try again
							</button>
						</div>
					) : panel?.pending === edge ? (
						<div key={edge} className="read-edge read-loading" data-side={edge}>
							Reading {edge} messages…
						</div>
					) : null;
				})}
				{(away || later) && (
					<button
						type="button"
						className="read-latest"
						onClick={() => {
							if (later) {
								panel?.latest();
								return;
							}
							latest();
							places?.delete(id);
						}}
					>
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
