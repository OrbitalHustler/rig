import { useCallback, useMemo } from "react";
import { Conversation as Reader } from "./conversation/Conversation";
import { project, useLog } from "./conversation/talk";
import { Badge } from "./dashboard/Badge";
import type { Conversation as Row } from "./dashboard/contract";
import { SeeHistory } from "./dashboard/Inbox";
import type { See } from "./dashboard/see";
import { Icon } from "./icon";
import { Marks } from "./marks";
import type { Conversation } from "./workspace";
import "./chat.css";

import { Journal } from "./journal";
import type { JournalSettings } from "./journal-settings";

import { Outgoing, useWriting, WriteBox } from "./writing/Panel";

export function Chat({
	inline,
	links: neighbors,
	places,
	middle,
	expand,
	settings,
	journal,
	showJournal,
	rows,
	row,
	openPeer,
	see,
	activity,
	close,
}: {
	inline: boolean;
	links?: React.ReactNode;
	places: Map<string, import("./conversation/Conversation").ReadingPlace>;
	middle: boolean;
	expand: () => void;
	settings: JournalSettings;
	journal: boolean;
	showJournal: (value: boolean) => void;
	rows: Conversation[];
	row: Conversation;
	openPeer: (key: string) => void;
	activity?: string;
	see: See;
	close: () => void;
}) {
	const id = row.key;
	const writer = useWriting(id, row.name ?? "Codex", see?.available ?? false);
	const links = rows.flatMap((peer) => {
		const outgoing = row.delegations?.[peer.key];
		const incoming = peer.delegations?.[id];
		return [
			...(outgoing ? [{ peer, direction: "to", client: outgoing }] : []),
			...(incoming ? [{ peer, direction: "from", client: incoming }] : []),
		];
	});
	const log = useLog(
		writer.editor.reader,
		!journal && see.available,
		writer.history,
	);
	const turns = useMemo(
		() => project(log.page, log.partial),
		[log.page, log.partial],
	);
	const number = String(row.number);
	const current = see.snapshot?.rows.find((r) => r.id === number);
	const badge: Row = current ?? {
		id: number,
		name: row.name ?? "Codex",
		agent: "codex",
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
	const detail = useCallback(
		async (turn: string, item: string) => {
			const data = await window.pages.talk(id, { kind: "detail", turn, item });
			if (!data) throw Error("Output unavailable");
			return data;
		},
		[id],
	);
	const header = (
		<>
			{(!inline || middle) && (
				<div className="chat-bar read-header">
					<button
						type="button"
						className="chat-fold"
						aria-label={
							middle
								? "Return from conversation"
								: "Show conversation in middle"
						}
						onClick={(e) => {
							if (middle) close();
							else if (e.detail !== 1 || e.altKey) expand();
						}}
					>
						<Badge row={badge} />
						<span>
							<strong title={row.name}>{row.name ?? "Codex"}</strong>
							<span>
								Codex #{row.number} · {activity ?? "Unavailable"}
							</span>
						</span>
					</button>
					<Marks
						target={{ kind: "conversation", id: number, name: badge.name }}
					/>
					<button
						type="button"
						className="chat-dismiss"
						aria-label="Close conversation"
						onClick={close}
					>
						<Icon name="close" />
					</button>
					{!middle && (
						<button
							type="button"
							className="chat-expand"
							aria-label="Open in middle"
							onClick={expand}
						>
							↗
						</button>
					)}
				</div>
			)}
			{neighbors}
			<div className="chat-views">
				<button
					type="button"
					aria-pressed={journal}
					onClick={() => showJournal(true)}
				>
					<Icon name="page" />
					Journal
				</button>
				<button
					type="button"
					aria-pressed={!journal}
					onClick={() => showJournal(false)}
				>
					Chat
				</button>
			</div>
			{journal && (
				<Journal
					id={id}
					settings={settings}
					events={
						row.number !== null ? (
							<SeeHistory id={String(row.number)} connected={see.available} />
						) : null
					}
				/>
			)}
			<div className="transcript" hidden={journal}>
				{links.length > 0 && (
					<div className="delegations">
						{links.map(({ peer, direction, client }) => (
							<div key={direction + peer.key}>
								Delegated {direction}{" "}
								<button type="button" onClick={() => openPeer(peer.key)}>
									#{peer.number} · <bdi>{peer.name ?? "Codex"}</bdi>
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
			aria-label="Codex conversation"
			className="chat"
			data-middle={middle}
		>
			<Reader
				now={Math.floor(Date.now() / 1000)}
				turns={turns}
				links={{}}
				open={() => {}}
				conversation={badge}
				detail={detail}
				earlier={log.earlier}
				panel={{
					places,
					header,
					hidden: journal,
					middle,
					outgoing: <Outgoing panel={writer} users={log.page?.users ?? []} />,
					target: writer.editor.target,
					reached: () => {
						writer.editor.target = undefined;
					},
					empty: log.page ? "No messages yet" : log.error ? "" : "Reading…",
				}}
			/>
			{!journal && <WriteBox panel={writer} />}
		</section>
	);
}
