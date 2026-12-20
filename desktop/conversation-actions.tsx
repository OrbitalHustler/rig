import "./conversation-actions.css";
import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import type { Assignment, Conversation, Usage, Watch } from "./workspace";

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

export function Notify({
	row,
	rows,
	assignment,
	close,
}: {
	row: Conversation;
	rows: Conversation[];
	assignment: Assignment;
	close: () => void;
}) {
	const dialog = useDialog();
	const [key, choose] = useState("");
	const [result, setResult] = useState<
		Watch | "checking" | "unknown" | "unverified"
	>();
	const peers = rows.filter((peer) => peer.key !== row.key);
	const recipient = peers.find((peer) => peer.key === key);
	async function submit() {
		if (!recipient || result) return;
		setResult("checking");
		const saved = await window.pages
			.notify({
				...assignment,
				worker: row.key,
				page: row.page,
				coordinator: recipient.key,
			})
			.catch(() => "unknown" as const);
		setResult(saved ?? "unverified");
	}
	return (
		<dialog
			ref={dialog}
			className="conversation-actions notify"
			aria-label="Notify on completion"
			onCancel={(e) => {
				if (result === "checking") e.preventDefault();
				else close();
			}}
		>
			<div>
				<strong>Notify on completion</strong>
				<div className="excerpt">{assignment.texts.join("\n")}</div>
				<code>Task {assignment.task}</code>
				<code>
					From #{row.number} · {row.key}
				</code>
				{!result && (
					<label>
						Notify{" "}
						<select
							value={recipient?.key ?? ""}
							onChange={(e) => choose(e.target.value)}
						>
							<option value="" disabled>
								{peers.length
									? "Choose a Codex conversation"
									: "No other linked Codex conversations"}
							</option>
							{peers.map((peer) => (
								<option key={peer.key} value={peer.key}>
									#{peer.number} · {peer.name ?? "Codex"}
								</option>
							))}
						</select>
					</label>
				)}
				{recipient && (
					<code>
						{typeof result === "object" && result.coordinator !== key
							? "Requested"
							: "To"}{" "}
						#{recipient.number} · {recipient.key}
					</code>
				)}
				{!result && (
					<p>
						Watch for 20 minutes from first registration. The recipient and
						deadline stay fixed. One completion notice may start work with the
						recipient’s permissions.
					</p>
				)}
				<div aria-live="polite">
					{result === "checking" && "Checking assignment and registering…"}
					{result === "unverified" &&
						"Not submitted. Refresh to verify the assignment and recipient."}
					{result === "unknown" &&
						"Registration unknown. The wake service may be offline. Check Saved watches before trying again."}
					{typeof result === "object" && (
						<>
							{result.coordinator !== key && (
								<code>
									Already registered for another recipient ·{" "}
									{result.coordinator}
								</code>
							)}
							<p>
								Saved watch · {status[result.state]}
								{result.state === "pending" && " (may have expired)"}
							</p>
							<Deadline watch={result} />
						</>
					)}
				</div>
				<div className="actions">
					<button
						type="button"
						disabled={result === "checking"}
						onClick={close}
					>
						{result ? "Close" : "Cancel"}
					</button>
					{!result && (
						<button
							type="button"
							className="start"
							disabled={!recipient}
							onClick={submit}
						>
							Notify once
						</button>
					)}
				</div>
			</div>
		</dialog>
	);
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
}: {
	row: Conversation;
	rows: Conversation[];
	close: () => void;
	read: (key: string) => void;
	herdr: () => void;
}) {
	const dialog = useDialog();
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
					<button type="button" onClick={herdr}>
						Open in Herdr ↗
					</button>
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
