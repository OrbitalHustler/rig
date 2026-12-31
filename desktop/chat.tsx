import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Conversation as Reader } from "./conversation/Conversation";
import { project, useLog } from "./conversation/talk";
import { Badge } from "./dashboard/Badge";
import { Completion } from "./dashboard/Completion";
import {
	type Navigate,
	openMode,
	type PendingWait,
	type Conversation as Row,
} from "./dashboard/contract";
import type { See } from "./dashboard/see";
import { quiet, WaitingFor } from "./dashboard/TeamCard";
import { clock, date, full, group, useSeconds } from "./date";
import { FolderChips } from "./folders";
import { Handover } from "./handover";
import { Icon } from "./icon";
import { Marks } from "./marks";
import { Models } from "./nodes/Models";
import { Titles } from "./nodes/Titles";
import { LinkContext } from "./Previews";
import { RowAction } from "./RowAction";
import { WorkNodes } from "./work-links";
import type { Conversation, Workspace } from "./workspace";
import "./chat.css";

import { Background } from "./Background";
import { peopleLinks } from "./conversation/contract";
import { useTransfers } from "./conversation/transfers";
import { JournalPane } from "./JournalPane";
import type { JournalSettings } from "./journal-settings";
import { ReadyChat } from "./nodes/ReadyChat";
import { Outgoing, useWriting, WriteBox } from "./writing/Panel";
export function Chat(props: Parameters<typeof BoundChat>[0]) {
	return props.row.ready ? (
		<ReadyChat key={props.row.key} {...props} node={props.row.ready} />
	) : (
		<BoundChat {...props} />
	);
}
function BoundChat({
	workspace,
	inline,
	page,
	links: neighbors,
	places,
	middle,
	settings,
	journal: requestedJournal,
	showJournal,
	rows,
	row,
	see,
	activity,
	close,
}: {
	workspace: Workspace;
	inline: boolean;
	page?: number;
	links?: React.ReactNode;
	places: Map<string, import("./conversation/Conversation").ReadingPlace>;
	middle: boolean;
	settings: JournalSettings;
	journal: boolean;
	showJournal: (value: boolean) => void;
	rows: Conversation[];
	row: Conversation;
	activity?: string;
	see: See;
	close: () => void;
}) {
	const journal = requestedJournal && row.provider === "codex";
	const id = row.key;
	const shell = useRef<HTMLElement>(null);
	const toggle = useRef<HTMLButtonElement>(null);
	function closeJournal() {
		showJournal(false);
		toggle.current?.focus({ preventScroll: true });
	}
	useEffect(() => {
		if (!journal) return;
		function onEscape(event: KeyboardEvent) {
			if (
				event.key !== "Escape" ||
				event.defaultPrevented ||
				document.querySelector("dialog[open],:popover-open")
			)
				return;
			if (!shell.current?.contains(document.activeElement)) return;
			event.preventDefault();
			showJournal(false);
			toggle.current?.focus({ preventScroll: true });
		}
		document.addEventListener("keydown", onEscape);
		return () => document.removeEventListener("keydown", onEscape);
	}, [journal, showJournal]);

	const provider = row.provider === "claude" ? "Claude" : "Codex";
	const writer = useWriting(
		id,
		row.firstWords ? provider : (row.name ?? provider),
		see?.available ?? false,
	);
	const links = rows.flatMap((peer) => {
		const outgoing = row.delegations?.[peer.key];
		const incoming = peer.delegations?.[id];
		return [
			...(outgoing ? [{ peer, direction: "to", client: outgoing }] : []),
			...(incoming ? [{ peer, direction: "from", client: incoming }] : []),
		];
	});
	const reader = writer.editor.reader(places, String(row.number));
	const log = useLog(reader, see.available, writer.history);
	useEffect(() => {
		if (
			row.provider !== "claude" ||
			journal ||
			!see.available ||
			!writer.editor.snapshot?.work?.turn
		)
			return;
		const timer = setInterval(() => {
			if (!document.hidden) reader.refresh();
		}, 450);
		return () => clearInterval(timer);
	}, [
		reader,
		row.provider,
		journal,
		see.available,
		writer.editor.snapshot?.work?.turn,
	]);
	const [waiting, wait] = useState("");
	useEffect(() => {
		wait("");
		if (log.page || log.error || journal) return;
		const timer = setTimeout(() => wait(id), 300);
		return () => clearTimeout(timer);
	}, [id, journal, log.page, log.error]);
	// A Journal jump waits for Talk's fresh page, even if this window kept an
	// older copy while the user read the journal.
	const [jump, seek] = useState<{
		turn: string;
		item?: string;
		read: number;
	}>();
	const [missing, report] = useState<false | "missing" | "failed">(false);

	const findTurn = useCallback(
		(turn: string, item?: string, exact = false) => {
			report(false);
			seek({
				turn,
				item,
				read: reader.refresh(exact ? { turn, item } : undefined),
			});
		},
		[reader],
	);
	const projected = useMemo(
		() => project(log.page, log.partial),
		[log.page, log.partial],
	);
	const turns = useTransfers(
		workspace,
		row,
		projected,
		middle ? "middle" : page,
		findTurn,
		writer.history,
	);
	const fresh = jump && log.read >= jump.read;
	const target =
		fresh &&
		!log.error &&
		turns.some(
			(t) =>
				t.id === jump.turn &&
				(jump.item ? t.items.some((i) => i.id === jump.item) : t.items.length),
		)
			? jump.turn
			: undefined;
	useEffect(() => {
		if (!jump || target || log.pending || (!fresh && see.available)) return;
		if (!see.available || log.error || log.failed?.earlier || !log.earlier) {
			report(
				!see.available || log.error || log.failed?.earlier
					? "failed"
					: "missing",
			);
			seek(undefined);
		} else if (log.page) log.earlier();
	}, [
		jump,
		target,
		log.error,
		log.failed?.earlier,
		log.pending,
		log.page,
		log.earlier,
		fresh,
		see.available,
	]);
	const { peers, badge } = useMemo(() => {
		const all = new Map(see.snapshot?.rows.map((r) => [r.id, r]));
		const contact = (chat: Conversation): Row =>
			all.get(String(chat.number)) ?? {
				id: String(chat.number),
				name:
					chat.name ??
					`${chat.provider === "claude" ? "Claude" : "Codex"} #${chat.number}`,
				agent: chat.provider,
				activity: "Idle",
				section: "Member",
				reason: "Earlier result",
				since: null,
				action: null,
				watch: "current",
				turn: null,
				nodes: [],
				questions: 0,
				watches: [],
				mail: [],
			};
		return { peers: peopleLinks(rows.map(contact)), badge: contact(row) };
	}, [see.snapshot, rows, row]);
	const follow: Navigate = (target, where) => {
		const chat = rows.find((r) => String(r.number) === target.id);
		if (chat) workspace.openChat(chat.key, where);
	};
	const detail = useCallback(
		async (turn: string, item: string) => {
			const data = await window.pages.talk(id, { kind: "detail", turn, item });
			if (!data) throw Error("Output unavailable");
			return data;
		},
		[id],
	);
	const now = useSeconds();
	const pendingWait = see.snapshot?.waits?.[badge.id];
	const silence = see.available && quiet(badge, now);
	const header = (
		<>
			{(!inline || middle) && (
				<div className="chat-bar read-header">
					<button
						type="button"
						className="chat-fold"
						aria-label={
							middle ? "Return from conversation" : "Close conversation panel"
						}
						onClick={close}
					>
						<Badge row={badge} />
						<span>
							<strong title={row.name}>{row.name ?? provider}</strong>
							<span>
								{provider} #{row.number} · {activity ?? "Unavailable"}
							</span>
						</span>
					</button>
					<Marks
						target={{ kind: "conversation", id: badge.id, name: badge.name }}
					/>
					<button
						type="button"
						className="chat-dismiss"
						aria-label="Close conversation"
						onClick={close}
					>
						<Icon name="close" />
					</button>
					{!middle && workspace.availableHome(row) === undefined && (
						<button
							type="button"
							className="chat-expand"
							aria-label="Open in middle"
							onClick={() => workspace.openChat(row.key, "middle")}
						>
							↗
						</button>
					)}
				</div>
			)}
			{neighbors}
			<div className="chat-views">
				<Titles key={row.key} row={row} workspace={workspace} />
				<WorkNodes workspace={workspace} row={row} />
			</div>
			{silence && <small className="quiet-time">{silence}</small>}
			{row.beginning && row.home !== row.beginning && (
				<div className="started-on">
					Started on:{" "}
					{workspace.pages.find((p) => p.id === row.beginning)?.title ||
						"Untitled"}{" "}
					#{row.beginning}
				</div>
			)}
			<FolderChips workspace={workspace} chat={String(row.number)} />
			{!journal && (
				<Handover
					reader={see.snapshot?.reader}
					number={String(row.number)}
					jump={findTurn}
				/>
			)}
			<div className="transcript">
				{(missing || jump) && (
					<div className="chat-error" role="status">
						{missing === "failed"
							? "Couldn’t load this part of the conversation. Try again."
							: missing
								? "This turn is unavailable in the current history."
								: "Finding this turn…"}
						<button
							type="button"
							onClick={() => {
								seek(undefined);
								report(false);
							}}
						>
							{missing ? "Dismiss" : "Cancel"}
						</button>
					</div>
				)}
				{links.length > 0 && (
					<div className="delegations">
						{links.map(({ peer, direction, client }) => (
							<div key={direction + peer.key}>
								Delegated {direction}{" "}
								<button
									type="button"
									onClick={(e) => workspace.openChat(peer.key, openMode(e))}
								>
									#{peer.number} ·{" "}
									<bdi>
										{peer.name ??
											(peer.provider === "claude" ? "Claude" : "Codex")}
									</bdi>
								</button>
								<div>
									Queued · Last saved client ID <code>{client}</code>
								</div>
							</div>
						))}
					</div>
				)}
				{(log.error || !see.available) && (
					<div className="chat-error" role="status">
						{log.page ? "Showing earlier history" : "History unavailable"}
					</div>
				)}
			</div>
		</>
	);
	return (
		<section
			aria-label={`${provider} conversation`}
			className="chat"
			ref={shell}
			data-middle={middle}
		>
			{journal && (
				<>
					<button
						className="journal-shade"
						type="button"
						aria-label="Dismiss journal"
						onClick={closeJournal}
					/>
					<JournalPane
						key={id}
						primary={middle || page !== undefined}
						workspace={workspace}
						id={id}
						settings={settings}
						number={row.number}
						connected={see.available}
						turns={projected}
						page={log.page}
						onClose={closeJournal}
						jump={(turn, item) => {
							findTurn(turn, item, true);
							if (
								shell.current?.querySelector(".journal-shade")?.getClientRects()
									.length
							)
								showJournal(false);
						}}
					/>
				</>
			)}
			<div className="chat-column">
				<LinkContext.Provider value={{ workspace, cwd: row.cwd }}>
					<Reader
						now={now}
						turns={turns}
						links={peers}
						open={follow}
						conversation={badge}
						detail={detail}
						earlier={log.earlier}
						panel={{
							head: log.head,
							pending: log.pending,
							failed: log.failed,
							seeking: !!jump || !see.available,
							later: log.later,
							latest: log.latest,
							places,
							header,
							hidden: false,
							middle,
							outgoing: (
								<Outgoing
									panel={writer}
									links={peers}
									open={follow}
									users={log.page?.users ?? []}
								/>
							),
							turn: target,
							item: jump?.item,
							found: () => seek(undefined),
							target: writer.editor.target,
							reached: () => {
								writer.editor.target = undefined;
							},
							empty: log.page
								? writer.editor.snapshot?.attempts.length ||
									writer.editor.snapshot?.messages?.length
									? ""
									: "No messages yet"
								: !log.error && waiting === id
									? "Reading…"
									: "",
						}}
					/>
				</LinkContext.Provider>
				{pendingWait && (
					<WakeIndicator
						key={pendingWait.request}
						wait={pendingWait}
						hasTargets={badge.watches.length > 0}
						paused={!!see.snapshot?.wakesPaused}
						disabled={
							!see.available ||
							!writer.editor.ready ||
							!writer.editor.snapshot?.current
						}
						wake={() =>
							writer.editor.act({
								kind: "wakeNow",
								request: pendingWait.request,
							})
						}
					>
						<WaitingFor row={badge} links={peers} open={follow} />
					</WakeIndicator>
				)}
				<WriteBox
					toolbar={
						writer.editor.snapshot || row.provider === "codex" ? (
							<Models
								disabled={!writer.editor.snapshot}
								provider={row.provider}
								node={id}
								key={id}
								turn={
									writer.editor.snapshot?.work?.kind === "running"
										? writer.editor.snapshot.work.turn
										: undefined
								}
								saved={
									writer.editor.snapshot
										? {
												provider: row.provider,
												model: writer.editor.snapshot.model ?? "",
												effort: writer.editor.snapshot.effort ?? "",
											}
										: undefined
								}
							>
								{row.provider === "codex" && (
									<button
										ref={toggle}
										type="button"
										title="Journal"
										aria-label="Journal"
										aria-pressed={journal}
										className="journal-toggle"
										onClick={() => showJournal(!journal)}
									>
										<svg viewBox="0 0 24 24" aria-hidden="true">
											<rect x="3" y="4" width="18" height="16" rx="3" />
											<path d="M10 4v16" />
										</svg>
									</button>
								)}
								<Background
									key={id}
									id={id}
									turns={log.page?.turns}
									jump={findTurn}
									available={see.available}
									provider={row.provider}
								/>
							</Models>
						) : null
					}
					panel={writer}
					badge={badge}
					latest={turns.at(-1)}
					completion={<Completion row={badge} see={see} />}
				/>
			</div>
		</section>
	);
}

function WakeIndicator({
	wait,
	hasTargets,
	paused,
	disabled,
	wake,
	children,
}: {
	wait: PendingWait;
	hasTargets: boolean;
	paused: boolean;
	disabled: boolean;
	wake: () => void;
	children: React.ReactNode;
}) {
	const { deadline, ready, claimed } = wait;
	const [now, tick] = useState(() => Math.floor(Date.now() / 1000));
	useEffect(() => {
		if (deadline === null || ready || claimed) return;
		const timer = window.setInterval(
			() => tick(Math.floor(Date.now() / 1000)),
			1000,
		);
		return () => clearInterval(timer);
	}, [deadline, ready, claimed]);
	const due = ready || (deadline !== null && now >= deadline);
	const when = deadline === null ? null : new Date(deadline * 1000);
	return (
		<div className="chat-wake">
			<Icon name="clock" />
			<div className="wake-info">
				{paused && !claimed && <span>Wakes paused</span>}
				{claimed ? (
					"Wake sent"
				) : due ? (
					"Wake pending"
				) : (
					<>
						{when && deadline !== null && Number.isFinite(when.getTime()) && (
							<time dateTime={when.toISOString()} title={full.format(when)}>
								{paused
									? "Scheduled for"
									: `Wakes ${hasTargets ? "within" : "in"} ${remaining(deadline - now)} ·`}{" "}
								{group(when) !== "Today" && `${date.format(when)} `}
								{clock(deadline)}
							</time>
						)}
						{children}
					</>
				)}
			</div>
			{!claimed && !due && (
				<RowAction
					disabled={paused || disabled}
					title={
						paused
							? "Resume automatic wakes in Conversations first"
							: "End this wait and let the agent continue"
					}
					onClick={wake}
				>
					Wake now
				</RowAction>
			)}
		</div>
	);
}
function remaining(seconds: number) {
	if (seconds < 60) return `${seconds} sec`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	return `${hours} hr${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}
