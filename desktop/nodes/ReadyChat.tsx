import type { ReactNode } from "react";
import { useEditor } from "../frame/windows";
import { WorkNodes } from "../work-links";
import type { Conversation, Workspace } from "../workspace";
import { Composer } from "../writing/Composer";
import { Models, useSelection } from "./Models";
import { Titles } from "./Titles";

export function ReadyChat({
	workspace,
	row,
	node,
	inline,
	middle,
	close,
	links,
	expand,
}: {
	workspace: Workspace;
	row: Conversation;
	node: number;
	inline: boolean;
	middle: boolean;
	close: () => void;
	links?: ReactNode;
	expand: () => void;
}) {
	const form = workspace.beginning(row.key);
	const takeover = useEditor(`chat/${row.key}`);
	const { choice, ready } = useSelection(
		row.key,
		form.uncertain?.choice ?? form.choice,
	);
	const provider = choice?.provider === "claude" ? "Claude" : "Codex";
	const confirm = form.uncertain
		? "Check launch"
		: form.pending?.length
			? "Start another"
			: undefined;
	const locked = !!(takeover || form.busy || form.uncertain);
	async function send() {
		if (
			takeover ||
			form.busy ||
			!form.text.trim() ||
			(!ready && !form.uncertain)
		)
			return;
		const request = form.uncertain ?? {
			choice,
			key: row.key,
			node: String(node),
			text: form.text,
			acknowledged: form.pending ?? [],
		};
		form.error = undefined;
		form.busy = workspace
			.launch(node, request, !!form.uncertain)
			.catch(() => null);
		form.changed();
		const result = await form.busy;
		form.busy = undefined;
		form.uncertain = result ? undefined : request;
		form.pending = result && "pending" in result ? result.pending : undefined;
		if (!result)
			form.error =
				"Rig lost the reply. Check whether it started before sending again.";
		else if ("refused" in result) form.error = result.refused;
		else if ("pending" in result)
			form.error =
				"An earlier launch is still pending. Start another conversation?";
		else localStorage.removeItem(`rig.model.${row.key}`);
		form.changed();
	}
	return (
		<section
			aria-label={`${provider} conversation`}
			className="chat ready-chat"
			data-middle={middle}
		>
			<div className="reader">
				{(!inline || middle) && (
					<div className="chat-bar read-header">
						<button
							type="button"
							className="chat-fold"
							onClick={middle ? close : expand}
						>
							{row.name ?? provider} #{row.number} · Ready
						</button>
						<button
							type="button"
							aria-label="Close conversation"
							onClick={close}
						>
							×
						</button>
					</div>
				)}
				{links}
				<div className="chat-views">
					<span>Chat</span>
					<Titles row={row} workspace={workspace} />
					<WorkNodes row={row} workspace={workspace} />
				</div>
				{row.home !== node && (
					<div className="started-on">
						First message uses the original node #{node}
					</div>
				)}
				<div className="first-instructions">
					Choose a model and effort below, then send your first message.
				</div>
			</div>
			<Models
				node={row.key}
				initial={choice}
				disabled={locked}
				onChoice={(c) => {
					form.choice = c;
					row.provider = c.provider;
					// A launch left running by another window must match the new choice too.
					form.edit(form.text);
				}}
			/>
			<Composer
				first
				loading={locked}
				conversation={{
					id: row.key,
					name: provider,
					turn: null,
					watch: "current",
				}}
				writing={{
					draft: form.text,
					canSend: ready && !locked && !confirm && workspace.canManage,
					work: null,
					queued: 0,
					requests: [],
					warning: form.error,
					act(_, a) {
						if (locked) return;
						if (a.kind === "edit") form.edit(a.text);
						if (a.kind === "send") void send();
					},
				}}
			>
				{takeover}
				{confirm && (
					<button
						type="button"
						disabled={!!form.busy || !!takeover}
						onClick={send}
					>
						{confirm}
					</button>
				)}
			</Composer>
		</section>
	);
}
