import "./conversation-actions.css";
import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import type { Conversation, Watch } from "./workspace";

const status = {
	pending: "Pending",
	stopped: "Stopped",
	uncertain: "Notice uncertain",
	queued: "Notice queued",
	observed: "Notice in history",
};

export function ConversationActions({
	row,
	rows,
	close,
	read,
	herdr,
}: {
	row: Conversation;
	rows: Conversation[];
	close: () => void;
	read: (key: string) => void;
	herdr: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
	const [snapshot, setSnapshot] = useState<Watch[] | "loading" | "error">();
	async function inspect() {
		if (snapshot === "loading") return;
		setSnapshot("loading");
		const waits = await window.pages.watches().catch(() => undefined);
		setSnapshot(
			waits?.filter((w) => w.worker === row.key || w.coordinator === row.key) ??
				"error",
		);
	}
	const peers = new Map(rows.map((peer) => [peer.key, peer]));
	return (
		<dialog
			className="conversation-actions"
			ref={dialog}
			aria-label={`Codex #${row.number} actions`}
			onCancel={close}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			<div>
				<div className="watch-heading">
					<strong>
						Codex #{row.number}
						{row.name && (
							<>
								{" "}
								· <bdi>{row.name}</bdi>
							</>
						)}
					</strong>
					<button type="button" aria-label="Close actions" onClick={close}>
						<Icon name="close" />
					</button>
				</div>
				<div className="actions">
					<button
						type="button"
						onClick={inspect}
						aria-disabled={snapshot === "loading"}
					>
						{snapshot ? "Refresh watches" : "Saved watches"}
					</button>
					<button type="button" onClick={() => read(row.key)}>
						Read in Rig
					</button>
					<button type="button" onClick={herdr}>
						Open in Herdr ↗
					</button>
				</div>
				<div aria-live="polite">
					{snapshot === "loading" && "Reading saved watches…"}
					{snapshot === "error" && "Saved watches unavailable."}
					{Array.isArray(snapshot) &&
						(snapshot.length === 0 ? (
							"No saved watches."
						) : (
							<>
								<p>Saved snapshot · Pending watches may have expired.</p>
								{snapshot.map((w) => {
									const outgoing = w.coordinator === row.key;
									const key = outgoing ? w.worker : w.coordinator;
									const peer = peers.get(key);
									return (
										<div className="watch" key={w.worker + w.task}>
											<div>
												<span>{outgoing ? "Watches" : "Watched by"}</span>
												{peer ? (
													<button
														type="button"
														onClick={() => read(key)}
														title="Read in Rig"
													>
														#{peer.number} <bdi>{peer.name ?? "Codex"}</bdi>
														<Icon name="chevron" />
													</button>
												) : (
													<span>Outside this list</span>
												)}
												<span data-state={w.state}>{status[w.state]}</span>
											</div>
											{!peer && <code>Rig {key}</code>}
											<code>Task {w.task}</code>
										</div>
									);
								})}
							</>
						))}
				</div>
			</div>
		</dialog>
	);
}
