import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Notify } from "./conversation-actions";
import { Icon } from "./icon";
import type { Assignment, Conversation } from "./workspace";
import "./chat.css";

import { Journal } from "./journal";
import { type Turn, Turns } from "./turns";

type Draft = { text: string; warning?: string } & (
	| { state: "loading" | "blocked" }
	| { state: "editing"; error?: string }
	| { state: "sending" | "uncertain" | "queued"; client: string }
);

// One renderer session. A send outlives its panel and publishes to the
// current subscriber, even if the original page has since been closed.
const drafts = new Map<string, Draft>();
const loading: Draft = { text: "", state: "loading" };
const empty: Draft = { text: "", state: "editing" };
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
function update(id: string, draft: Draft) {
	drafts.set(id, draft);
	for (const listener of listeners) listener();
}
async function recover(id: string) {
	if (drafts.has(id)) return;
	update(id, loading);
	const copy = await window.pages.recoverChat(id).catch(() => undefined);
	if (copy === undefined) update(id, { state: "blocked", text: "" });
	else update(id, copy ? { state: "uncertain", ...copy } : empty);
}

async function discard(id: string, draft: Draft) {
	if (
		drafts.get(id) !== draft ||
		draft.state !== "uncertain" ||
		!window.confirm("Discard this copy? The message may already be queued.")
	)
		return;
	const cleared = await window.pages
		.discardChat(id, draft.client, draft.text)
		.catch(() => false);
	if (drafts.get(id) === draft)
		update(
			id,
			cleared ? empty : { ...draft, warning: "Could not discard this copy." },
		);
}

async function send(id: string, draft: Draft) {
	if (
		drafts.get(id) !== draft ||
		draft.state !== "editing" ||
		!draft.text.trim()
	)
		return;
	const client = crypto.randomUUID();
	const text = draft.text;
	update(id, { state: "sending", client, text });
	const result = await window.pages
		.sendChat(id, client, text)
		.catch(() => undefined);
	const warning = result?.warning;
	if (result?.queued) update(id, { state: "queued", client, text, warning });
	else if (result?.error)
		update(id, { state: "editing", text, error: result.error, warning });
	else update(id, { state: "uncertain", client, text });
}

function Composer({ id, turns }: { id: string; turns?: Turn[] }) {
	useEffect(() => {
		void recover(id);
	}, [id]);
	const draft = useSyncExternalStore(
		subscribe,
		() => drafts.get(id) ?? loading,
	);
	const locked = draft.state !== "editing" && draft.state !== "queued";
	const oversized = new TextEncoder().encode(draft.text).length > 65536;
	function feedback() {
		switch (draft.state) {
			case "loading":
				return "Checking for an interrupted send…";
			case "blocked":
				return "Cannot check for an interrupted send. Reopen Rig to try again.";
			case "editing":
				if (oversized) return "Reply exceeds 64 KiB";
				return draft.error
					? `Not sent · ${draft.error}`
					: "Drafts stay in this window";
			case "sending":
				return "Sending…";
			case "queued":
			case "uncertain": {
				const matches = turns?.some(
					({ assignment }) =>
						assignment?.task === draft.client &&
						assignment.texts.length === 1 &&
						assignment.texts[0] === draft.text,
				);
				// History projects text only. Other input parts may have been omitted.
				const hint = "History has a matching ID and text.";
				if (draft.state === "queued")
					return matches ? `Queued · ${hint}` : "Queued · Refresh for replies";
				return (
					<>
						Receipt unknown.{" "}
						{matches ? hint : "Check CLI status and history before resending."}{" "}
						<br />
						Client <code>{draft.client}</code>
						<br />
						Rig <code>{id}</code>
					</>
				);
			}
		}
	}
	return (
		<div className="composer">
			<textarea
				aria-label="Reply to Codex"
				rows={2}
				placeholder="Reply to Codex…"
				readOnly={locked}
				value={draft.state === "queued" ? "" : draft.text}
				onChange={(e) => {
					if (!locked) update(id, { state: "editing", text: e.target.value });
				}}
			/>
			<div>
				<span aria-live="polite">
					{feedback()} {draft.warning}
				</span>
				{draft.state === "uncertain" ? (
					<button type="button" onClick={() => discard(id, draft)}>
						Discard draft
					</button>
				) : (
					<button
						type="button"
						disabled={
							draft.state !== "editing" || !draft.text.trim() || oversized
						}
						onClick={() => send(id, draft)}
					>
						Send
					</button>
				)}
			</div>
		</div>
	);
}

export function Chat({
	rows,
	row,
	openPeer,
	activity,
	close,
}: {
	rows: Conversation[];
	row: Conversation;
	openPeer: (key: string) => void;
	activity?: string;
	close: () => void;
}) {
	const id = row.key;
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
	const [journal, showJournal] = useState(false);
	const displayed = useRef<Turn[]>(undefined);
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
	useEffect(() => {
		void refresh();
	}, [refresh]);
	useLayoutEffect(() => {
		if (!journal && turns && displayed.current !== turns && history.current) {
			displayed.current = turns;
			history.current.scrollTop = history.current.scrollHeight;
		}
	}, [turns, journal]);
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
			{journal && <Journal id={id} />}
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
				<div className="history" ref={history}>
					{turns?.length === 0 && "No messages yet"}
					<Turns
						turns={turns ?? []}
						notify={select}
						disabled={loading || !!error}
					/>
				</div>
				{selected && (
					<Notify
						row={row}
						rows={rows}
						assignment={selected}
						close={() => select(undefined)}
					/>
				)}
				<Composer id={id} turns={loading || error ? undefined : turns} />
			</div>
		</section>
	);
}
