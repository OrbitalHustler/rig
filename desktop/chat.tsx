import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Notify } from "./conversation-actions";
import { SeeHistory } from "./dashboard/Inbox";
import type { See } from "./dashboard/see";
import { Icon } from "./icon";
import type { Assignment, Conversation } from "./workspace";
import "./chat.css";

import { Journal } from "./journal";
import type { JournalSettings } from "./journal-settings";
import { type Turn, Turns } from "./turns";
import { Outgoing, useWriting, WriteBox } from "./writing/Panel";

export function Chat({
	settings,
	journal,
	showJournal,
	rows,
	recipients,
	row,
	openPeer,
	see,
	activity,
	close,
}: {
	settings: JournalSettings;
	journal: boolean;
	showJournal: (value: boolean) => void;
	rows: Conversation[];
	recipients: Conversation[];
	row: Conversation;
	openPeer: (key: string) => void;
	activity?: string;
	see: See;
	close: () => void;
}) {
	const id = row.key;
	const writer = useWriting(id, row.name ?? "Codex", see?.available ?? false);
	const [selected, select] = useState<Assignment>();
	const links = rows.flatMap((peer) => {
		const outgoing = row.delegations?.[peer.key];
		const incoming = peer.delegations?.[id];
		return [
			...(outgoing ? [{ peer, direction: "to", client: outgoing }] : []),
			...(incoming ? [{ peer, direction: "from", client: incoming }] : []),
		];
	});
	const [turns, setTurns] = useState<Turn[]>();
	const [error, setError] = useState("");
	const [loading, setLoading] = useState(true);

	const atEnd = useRef(true);
	const history = useRef<HTMLDivElement>(null);
	const reading = useRef(false);
	const refresh = useCallback(async () => {
		if (reading.current) return;
		reading.current = true;
		setLoading(true);
		const reply = await window.pages.readChat(id).catch(() => undefined);
		reading.current = false;
		setLoading(false);
		if (reply?.turns) {
			setTurns(reply.turns);
			setError("");
		} else setError(reply?.error ?? "Read failed");
	}, [id]);
	// The initial local snapshot supplies the first history key.
	const waiting = see?.available && writer.editor.available === undefined;
	const version = writer.history;
	const readVersion = useRef<string>(undefined);
	useEffect(() => {
		if (waiting || (loading && reading.current)) return;
		if (readVersion.current === version && !loading) return;
		readVersion.current = version;
		void refresh();
	}, [refresh, version, loading, waiting]);
	useLayoutEffect(() => {
		if (journal || !turns || !history.current) return;
		const editor = writer.editor;
		if (editor.target && editor.snapshot) {
			const item = history.current.querySelector<HTMLElement>(
				`[data-attempt="${CSS.escape(editor.target)}"]`,
			);
			editor.target = undefined;
			if (item) {
				item.scrollIntoView({ block: "center" });
				atEnd.current = false;
				return;
			}
		}
		if (atEnd.current) history.current.scrollTop = history.current.scrollHeight;
	}, [turns, journal, writer]);
	return (
		<section aria-label="Codex conversation" className="chat">
			<div className="chat-bar">
				<div>
					<strong title={row.name}>{row.name ?? "Codex"}</strong>
					<span>
						Codex #{row.number} · {activity ?? "Unavailable"}
					</span>
				</div>
				<button type="button" aria-label="Close conversation" onClick={close}>
					<Icon name="close" />
				</button>
			</div>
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
					Transcript
				</button>
				{!journal && (
					<button type="button" disabled={loading} onClick={refresh}>
						{loading ? "Reading…" : "Refresh"}
					</button>
				)}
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
				{error && (
					<div className="chat-error">
						{turns ? "Showing earlier history" : "History unavailable"} ·{" "}
						{error}
					</div>
				)}
				<div
					className="history"
					ref={history}
					onScroll={({ currentTarget: node }) => {
						atEnd.current =
							node.scrollHeight - node.scrollTop - node.clientHeight < 40;
					}}
				>
					{turns?.length === 0 && "No messages yet"}
					<Turns
						turns={turns ?? []}
						notify={select}
						disabled={loading || !!error}
					/>
					<Outgoing panel={writer} turns={turns ?? []} />
				</div>
				{selected && (
					<Notify
						row={row}
						rows={recipients}
						assignment={selected}
						close={() => select(undefined)}
					/>
				)}
				<WriteBox panel={writer} />
			</div>
		</section>
	);
}
