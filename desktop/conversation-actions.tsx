import "./conversation-actions.css";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import type { Conversation, Usage } from "./workspace";

export function useDialog() {
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
	return dialog;
}

const counts = new Intl.NumberFormat();
function TokenDetails({ usage }: { usage: Usage }) {
	const count = (n: number | null) =>
		n === null ? "Unavailable" : counts.format(n);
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
	marks,
	close,
	read,
	herdr,
	restart,
	check,
}: {
	row: Conversation;
	marks?: ReactNode;
	close: () => void;
	read: (key: string) => void;
	herdr: () => void;
	restart?: () => void;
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
					{marks}
					<button type="button" aria-label="Close actions" onClick={close}>
						<Icon name="close" />
					</button>
				</div>
				{check && <div className="folder-path">{row.cwd}</div>}
				<div className="actions">
					{row.ready && (
						<button type="button" onClick={() => read(row.key)}>
							Read in Rig
						</button>
					)}
					{row.bound && row.provider === "codex" && (
						<>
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
					{row.bound && row.provider === "claude" && (
						<>
							<button type="button" onClick={() => read(row.key)}>
								Read in Rig
							</button>
							{restart && (
								<button type="button" onClick={restart}>
									Restart Claude
								</button>
							)}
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
			</div>
		</dialog>
	);
}
