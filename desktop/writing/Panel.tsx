import { type ReactNode, useEffect } from "react";
import type { ReaderProps } from "../conversation/contract";
import type { User } from "../conversation/talk";
import { watch } from "../dashboard/see";
import { useEditor } from "../frame/windows";
import { RowAction } from "../RowAction";
import { caption } from "../Screenshots";
import {
	Composer,
	type ComposerExtras,
	Delivery,
	DeliveryStatus,
} from "./Composer";
import type { Attempt, Writing } from "./contract";
import type {
	DeliveryState,
	Message,
	Outgoing as Submission,
} from "./generated";
import { Delivered, Letter } from "./Mail";
import { replyFocus, writing } from "./session";
import "./panel.css";

const label: Record<DeliveryState, Attempt["state"]> = {
	delivered: "Delivered",
	sending: "Sending…",
	queued: "Queued",
	checking: "Checking…",
	refused: "Not sent",
	unknown: "This may not have arrived",
};
export function useWriting(id: string, name: string, connected: boolean) {
	const editor = writing.for(id);
	useEffect(() => {
		if (!connected) return;
		editor.viewers++;
		const reader = watch(
			window.pages.onDashboard,
			() => editor.read(),
			() => {},
		);
		return () => {
			reader.stop();
			if (!--editor.viewers) editor.disconnect();
		};
	}, [editor, connected]);

	const s = editor.snapshot;
	const canSend = connected && editor.ready;
	const current = canSend && s?.current;
	const controls: Writing = {
		started: s?.started,
		context: s?.context,
		canSteer: s?.canSteer,
		draft: editor.revision?.text ?? editor.draft,
		canSend,
		sending: !!editor.sending,
		change: s?.change,
		queued:
			(s?.attempts.filter((a) => a.state === "queued").length ?? 0) +
			(s?.messages?.length ?? 0),
		work: s?.work ?? null,
		requests: editor.requests.map((r) =>
			r.kind === "terminal"
				? r
				: {
						...r,
						environmentId: r.environmentId ?? undefined,
						reason: r.reason ?? undefined,
						networkApprovalContext: r.networkApprovalContext ?? undefined,
					},
		),
		warning:
			!connected || !editor.available
				? "Writing unavailable. Checking for updates…"
				: editor.warning || editor.removalWarning || s?.warning || undefined,
		act: (_, action) => editor.act(action, s?.change),
	};
	return {
		change: s?.change,
		history: JSON.stringify([
			s?.change,
			s?.receipts,
			s?.attempts.filter((a) => a.state === "delivered").map((a) => a.id),
		]),
		editor,
		props: {
			conversation: {
				id,
				name,
				turn: s?.work?.turn ?? null,
				watch: current ? ("current" as const) : ("catching up" as const),
			},
			writing: controls,
		},
	};
}
type Panel = NonNullable<ReturnType<typeof useWriting>>;

function SendNow({
	editor,
	message,
}: {
	editor: Panel["editor"];
	message: Message;
}) {
	const snapshot = editor.snapshot;
	if (!snapshot?.canSteer) return null;
	return (
		<RowAction
			className="edit-queued"
			disabled={
				!editor.ready ||
				!!editor.revision ||
				!snapshot.current ||
				snapshot.work?.kind === "stopping"
			}
			onClick={() =>
				editor.act({
					kind: "promote",
					request: message.requestId,
					text: message.text,
				})
			}
		>
			Send now
		</RowAction>
	);
}

export function WriteBox({
	panel,
	toolbar,
	...extras
}: { panel: Panel; toolbar?: ReactNode } & ComposerExtras) {
	const { editor } = panel;
	const queued = editor.snapshot?.messages?.filter((m) => m.sender === null);
	return (
		<>
			{!!queued?.length && (
				<section className="queued-followups" aria-label="Queued messages">
					{queued.map((m) => (
						<div
							key={JSON.stringify([m.requestId, m.text])}
							className="outgoing"
							data-voice="user"
						>
							<div>{caption(m.text)}</div>
							<small title="Sends when available while Rig is open">
								Queued in Rig
							</small>
							<div className="waiting-actions">
								<SendNow editor={editor} message={m} />
								<button
									type="button"
									className="edit-queued"
									disabled={!editor.ready || !!editor.revision}
									onClick={() => editor.beginRevision(m, replyFocus)}
								>
									Edit
								</button>
								<RowAction
									className="remove-queued"
									disabled={!editor.ready}
									onClick={() =>
										editor.act({ kind: "unsend", request: m.requestId })
									}
								>
									Remove
								</RowAction>
							</div>
						</div>
					))}
				</section>
			)}
			{toolbar}
			<EditorBox panel={panel} {...extras} />
		</>
	);
}
function EditorBox({ panel, ...extras }: { panel: Panel } & ComposerExtras) {
	const { editor } = panel;
	const take = editor.focus === replyFocus;
	const takeover = useEditor(`chat/${editor.id}`, take);
	if (takeover)
		return (
			<div className="composer write-box">
				{takeover}
				{panel.props.writing.warning && (
					<div role="status">{panel.props.writing.warning}</div>
				)}
				<textarea
					aria-label="Message"
					readOnly
					value={caption(panel.props.writing.draft)}
				/>
			</div>
		);
	const revision = editor.revision;
	const question = !revision && editor.reply;
	return (
		<Composer
			{...panel.props}
			{...extras}
			loading={!editor.snapshot || (!!revision && editor.busy)}
			revision={
				revision
					? {
							waiting: editor.editingWaiting,
							keep: () => editor.finishRevision(replyFocus, true),
							save: () => void editor.saveRevision(),
							other: !!editor.draft,
						}
					: undefined
			}
			focus={
				take
					? () => {
							editor.focus = undefined;
						}
					: undefined
			}
		>
			{revision && (
				<div className="reply-target">
					<div>
						{editor.editingWaiting
							? "Editing waiting message"
							: "The original left the queue or changed. Your edit is still here."}
					</div>
					<RowAction
						disabled={editor.busy}
						onClick={() => editor.finishRevision(replyFocus)}
					>
						Cancel edit
					</RowAction>
				</div>
			)}
			{question && (
				<div className="reply-target">
					<div>
						<strong>{question.why}</strong>
						<p>{question.text}</p>
					</div>
					<RowAction
						aria-label="Cancel reply"
						title="Keep the draft and send separately"
						onClick={() => editor.selectReply(undefined, replyFocus)}
					>
						Cancel reply
					</RowAction>
				</div>
			)}
		</Composer>
	);
}

export function Outgoing({
	panel,
	users,
	links,
	open,
}: Pick<ReaderProps, "links" | "open"> & {
	panel: Panel;
	users: User[];
}) {
	const { editor, props } = panel;
	const shown = new Map(users.map((u) => [u.client, u]));
	function displayed(attempt: Submission) {
		const item = shown.get(attempt.client);
		return attempt.cards
			? !!item?.cards
			: item?.texts.join("\n") === caption(attempt.text);
	}
	return (
		<>
			{editor.snapshot?.attempts.map((a) =>
				displayed(a) ? null : (
					<Delivery
						key={JSON.stringify([
							a.id,
							a.queue,
							a.retryable ? panel.change : null,
						])}
						{...props}
						attempt={{
							...a,
							kind: "attempt",
							mode: a.mode === "Now" ? "Now" : "When it has time",
							state: label[a.state],
							removable: !!a.queue && a.state === "queued",
							warning: a.warning ?? undefined,
						}}
					>
						{a.cards ? (
							<Delivered
								cards={a.cards}
								raw={caption(a.text)}
								links={links}
								open={open}
							/>
						) : null}
					</Delivery>
				),
			)}
			{editor.snapshot?.messages?.map((m) =>
				m.sender ? (
					<Letter
						key={m.requestId}
						message={m}
						links={links}
						open={open}
						waiting={
							<>
								<small>
									{editor.snapshot?.work?.kind === "stopped"
										? "Queued · Conversation stopped"
										: "Queued in Rig"}
								</small>
								<SendNow editor={editor} message={m} />
							</>
						}
					/>
				) : null,
			)}
			{editor.sending && (
				<div className="outgoing read-message" data-voice="user">
					<div>{caption(editor.sending)}</div>
					<DeliveryStatus state={editor.failed ? "Checking…" : "Sending…"} />
				</div>
			)}
		</>
	);
}
