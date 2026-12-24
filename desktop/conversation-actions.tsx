import "./conversation-actions.css";
import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import type { Conversation, Usage, Watch } from "./workspace";

const status = {
	pending: "Pending",
	stopped: "Stopped",
	uncertain: "Notice uncertain",
	queued: "Notice queued",
	observed: "Notice in history",
};

export function useDialog() {
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
	return dialog;
}

function Deadline({ watch }: { watch: Watch }) {
	return <div>Deadline · {new Date(watch.deadlineMs).toLocaleString()}</div>;
}

function TokenDetails({ usage }: { usage: Usage }) {
	const count = (n: number | null) => n?.toLocaleString() ?? "Unavailable";
	return (
		<>
			<dl className="token-details">
				<dt>Input</dt>
				<dd>{count(usage.input)}</dd>
				<dt>Of which cached</dt>
				<dd>{count(usage.cached)}</dd>
				<dt>Output</dt>
				<dd>{count(usage.output)}</dd>
				<dt>Of which reasoning</dt>
				<dd>{count(usage.reasoning)}</dd>
				<dt>Total tokens</dt>
				<dd>{count(usage.total)}</dd>
			</dl>
			Latest saved Codex snapshot. Rig adds no helper or fork usage. Forks may
			inherit counts. Compaction, reverts or lost history can leave gaps.
		</>
	);
}

export function ConversationActions({
	row,
	rows,
	close,
	read,
	herdr,
	check,
}: {
	row: Conversation;
	rows: Conversation[];
	close: () => void;
	read: (key: string) => void;
	herdr: () => void;
	check?: () => void;
}) {
	const dialog = useDialog();
	const identity =
		(row.provider === "codex" ? "Codex" : "Claude") +
		(row.number !== null ? ` #${row.number}` : "");
	const [usage, setUsage] = useState<Usage | "loading" | "error">();
	async function inspectUsage() {
		if (usage === "loading") return;
		setUsage("loading");
		const result = await window.pages.usage(row.key).catch(() => undefined);
		setUsage(result?.usage ?? "error");
	}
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
			aria-label={`${identity} actions`}
			onCancel={close}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			<div>
				<div className="watch-heading">
					<strong>
						{identity}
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
				{check && <div className="folder-path">{row.cwd}</div>}
				<div className="actions">
					{row.bound && row.provider === "codex" && (
						<>
							<button
								type="button"
								onClick={inspect}
								aria-disabled={snapshot === "loading"}
							>
								{snapshot ? "Refresh watches" : "Saved watches"}
							</button>
							<button
								type="button"
								onClick={inspectUsage}
								aria-disabled={usage === "loading"}
								title="Read latest saved token usage"
							>
								Usage
							</button>
							<button type="button" onClick={() => read(row.key)}>
								Read in Rig
							</button>
						</>
					)}
					{check && (
						<button type="button" onClick={check}>
							Check
						</button>
					)}
					{row.bound && (
						<button type="button" onClick={herdr}>
							Open in Herdr ↗
						</button>
					)}
				</div>
				<div aria-live="polite">
					{usage === "loading" && "Reading token usage…"}
					{usage === "error" && "Token usage unavailable."}
					{typeof usage === "object" && <TokenDetails usage={usage} />}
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
											<Deadline watch={w} />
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
