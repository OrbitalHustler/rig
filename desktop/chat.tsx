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

type Message =
	| { role: "user"; texts: string[]; clientId: string | null }
	| { role: "assistant"; text: string; phase: string | null };
export type Turn = {
	assignment?: Assignment;
	id: string;
	status: string;
	messages: Message[];
};
type Draft = { text: string } & (
	| { state: "editing"; error?: string }
	| { state: "sending" | "uncertain" | "queued"; client: string }
);

// One renderer session. A send outlives its panel and publishes to the
// current subscriber, even if the original page has since been closed.
const drafts = new Map<string, Draft>();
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
	if (result?.queued) update(id, { state: "queued", client, text: "" });
	else if (result?.error)
		update(id, { state: "editing", text, error: result.error });
	else update(id, { state: "uncertain", client, text });
}

function Composer({ id, turns }: { id: string; turns?: Turn[] }) {
	const draft = useSyncExternalStore(subscribe, () => drafts.get(id) ?? empty);
	const locked = draft.state === "sending" || draft.state === "uncertain";
	const oversized = new TextEncoder().encode(draft.text).length > 65536;
	function feedback() {
		switch (draft.state) {
			case "editing":
				if (oversized) return "Reply exceeds 64 KiB";
				return draft.error
					? `Not sent · ${draft.error}`
					: "Drafts stay in this window";
			case "sending":
				return "Sending…";
			case "queued":
			case "uncertain": {
				const seen = turns?.some((turn) =>
					turn.messages.some(
						(m) => m.role === "user" && m.clientId === draft.client,
					),
				);
				if (draft.state === "queued")
					return seen ? "In history" : "Queued · Refresh for replies";
				return (
					<>
						{seen
							? "Found in history."
							: "Receipt unknown. Check CLI status and history before sending again."}{" "}
						<code>{draft.client}</code> · Rig <code>{id}</code>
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
				value={draft.text}
				onChange={(e) => {
					if (!locked) update(id, { state: "editing", text: e.target.value });
				}}
			/>
			<div>
				<span aria-live="polite">{feedback()}</span>
				{draft.state === "uncertain" ? (
					<button
						type="button"
						onClick={() => {
							if (
								window.confirm(
									"Discard this copy? The message may already be queued.",
								)
							)
								update(id, empty);
						}}
					>
						Discard draft
					</button>
				) : (
					<button
						type="button"
						disabled={locked || !draft.text.trim() || oversized}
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
		if (turns && history.current)
			history.current.scrollTop = history.current.scrollHeight;
	}, [turns]);
	return (
		<section aria-label="Codex conversation" className="chat">
			<div className="chat-bar">
				<div>
					<strong title={row.name}>{row.name ?? "Codex"}</strong>
					<span>
						Codex #{row.number} · {activity ?? "Unavailable"}
					</span>
				</div>
				<button type="button" disabled={loading} onClick={refresh}>
					{loading ? "Reading…" : "Refresh"}
				</button>
				<button type="button" aria-label="Close conversation" onClick={close}>
					<Icon name="close" />
				</button>
			</div>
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
					{turns ? "Showing earlier history" : "History unavailable"} · {error}
				</div>
			)}
			<div className="history" ref={history}>
				{turns?.length === 0 && "No messages yet"}
				{turns?.map((turn) => (
					<div className="turn" key={turn.id}>
						<small>{turn.status}</small>
						{turn.messages.length === 0 && "No text messages"}
						{Array.from(turn.messages.entries(), ([ordinal, m]) => (
							// Messages have only their ordinal in a read-only turn snapshot.
							<div className={m.role} key={`${turn.id}-${ordinal}`}>
								<b>
									{m.role === "user"
										? "User"
										: m.phase === "commentary"
											? "Codex · Update"
											: "Codex"}
								</b>
								{m.role === "user" && turn.assignment && (
									<button
										type="button"
										disabled={loading || !!error}
										onClick={() => select(turn.assignment)}
									>
										Notify on completion…
									</button>
								)}
								<div>
									{(m.role === "user" ? m.texts.join("\n") : m.text) ||
										"No text"}
								</div>
							</div>
						))}
					</div>
				))}
			</div>
			{selected && (
				<Notify
					row={row}
					rows={rows}
					assignment={selected}
					close={() => select(undefined)}
				/>
			)}
			<Composer id={id} turns={turns} />
		</section>
	);
}
