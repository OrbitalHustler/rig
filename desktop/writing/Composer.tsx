import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Conversation } from "../dashboard/contract";
import { RowAction } from "../RowAction";
import { withinPanel } from "../reveal";
import { caption, useScreenshots } from "../Screenshots";
import type { Action, Attempt, Request, Writing } from "./contract";
import "./writing.css";

type Props = {
	conversation: Pick<Conversation, "id" | "name" | "turn" | "watch">;
	writing: Writing;
};
function targetReady({ conversation, writing }: Props) {
	return conversation.watch === "current" && writing.work?.kind !== "stopping";
}

export function Delivery({
	attempt,
	children,
	...props
}: Props & { attempt: Attempt; children?: ReactNode }) {
	const [confirm, setConfirm] = useState(false);
	const uncertain = attempt.state === "This may not have arrived";
	const held =
		attempt.state === "Queued" && props.writing.work?.kind === "stopped";
	return (
		<div
			data-attempt={attempt.id}
			aria-live="polite"
			className="read-message outgoing"
			data-voice="user"
		>
			{children ?? <div>{caption(attempt.text)}</div>}
			<small>{held ? "Waiting for you" : attempt.state}</small>
			{(held || attempt.removable) && attempt.removable !== false && (
				<RowAction
					className="remove-queued"
					disabled={!targetReady(props) || attempt.removing}
					onClick={() =>
						props.writing.act(props.conversation.id, {
							kind: "remove",
							attempt: attempt.id,
						})
					}
				>
					{attempt.removing ? "Removing…" : "Remove"}
				</RowAction>
			)}
			{attempt.warning && <div>{attempt.warning}</div>}
			{attempt.retryable !== false &&
				(uncertain || attempt.state === "Not sent") && (
					<div className="write-actions">
						{uncertain && confirm && (
							<>
								<span>This could send a duplicate.</span>
								<button type="button" onClick={() => setConfirm(false)}>
									Cancel
								</button>
							</>
						)}
						<button
							type="button"
							disabled={!targetReady(props)}
							onClick={() => {
								if (uncertain && !confirm) {
									setConfirm(true);
									return;
								}
								props.writing.act(props.conversation.id, {
									kind: "retry",
									attempt: attempt.id,
								});
							}}
						>
							{uncertain && confirm ? "Send anyway" : "Send again"}
						</button>
					</div>
				)}
		</div>
	);
}
// Render directional overrides, invisible format characters and controls as text.
function visible(value: string) {
	return value.replace(
		/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu,
		(c) =>
			c === "\n"
				? c
				: `⟦U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}⟧`,
	);
}
export function Permission({
	request,
	disabled,
	act,
}: {
	request: Request;
	disabled: boolean;
	act: (action: Action) => void;
}) {
	if (request.kind === "terminal")
		return <p>Answer this request in the terminal.</p>;
	const network = request.networkApprovalContext;
	return (
		<section className="permission">
			<strong>Asks permission</strong>
			{request.reason && <div>{visible(request.reason)}</div>}
			<div>Folder · {visible(request.cwd)}</div>
			{request.environmentId && (
				<div>Environment · {visible(request.environmentId)}</div>
			)}
			{network && (
				<div>
					Network · {visible(network.protocol)} · {visible(network.host)}
				</div>
			)}
			{request.additionalPermissions != null && (
				<div>
					Extra permissions ·{" "}
					{visible(JSON.stringify(request.additionalPermissions))}
				</div>
			)}
			<pre dir="ltr">{visible(request.command)}</pre>
			<div className="write-actions">
				{request.accept && (
					<RowAction
						className="write-send"
						disabled={disabled || request.answering}
						onClick={() =>
							act({ kind: "answer", key: request.key, decision: "accept" })
						}
					>
						Allow
					</RowAction>
				)}
				<RowAction
					disabled={disabled || request.answering}
					onClick={() =>
						act({ kind: "answer", key: request.key, decision: "decline" })
					}
				>
					Deny
				</RowAction>
				<span>
					{request.answering
						? "Answering…"
						: request.accept
							? "This command only"
							: "Allow in the terminal"}
				</span>
			</div>
		</section>
	);
}
export function Composer(
	props: Props & {
		loading?: boolean;
		revision?: {
			waiting: boolean;
			other: boolean;
			save: () => void;
			keep: () => void;
		};
		children?: ReactNode;
		focus?: () => void;
	},
) {
	const { conversation, writing, revision } = props;
	const { work, draft, requests, mode } = writing;
	const field = useRef<HTMLTextAreaElement>(null);
	useLayoutEffect(() => {
		if (props.focus && !props.loading) {
			field.current?.focus();
			props.focus();
		}
	}, [props.focus, props.loading]);
	const disabled = !targetReady(props);
	const act = (action: Action) => writing.act(conversation.id, action);
	const turn = conversation.turn;
	const waiting = writing.queued;
	const tooLong = new TextEncoder().encode(draft).length > 65536;
	const shots = useScreenshots(
		conversation.id,
		draft,
		(text) => act({ kind: "edit", text }),
		!!props.loading,
	);
	useLayoutEffect(() => {
		const box = field.current?.closest<HTMLElement>(".here .write-box");
		if (!box) return;
		const observer = new ResizeObserver(() => {
			if (
				box.contains(document.activeElement) &&
				box.querySelector(".screenshots")
			) {
				box.querySelector(".write-send")?.scrollIntoView({ block: "nearest" });
			}
		});
		observer.observe(box);
		return () => observer.disconnect();
	}, []);
	const sendDisabled =
		shots.pending ||
		!(writing.canSend ?? !disabled) ||
		writing.sending ||
		tooLong ||
		!draft.trim();
	function send() {
		if (sendDisabled) return;
		if (revision) {
			if (revision.waiting) revision.save();
			return;
		}
		act({ kind: "send", turn, text: draft, mode });
		field.current?.focus();
	}
	return (
		<div className="composer write-box">
			{requests.length > 0 && (
				<div className="permissions">
					{requests.map((request) => (
						<Permission
							key={request.key}
							request={request}
							disabled={disabled}
							act={act}
						/>
					))}
				</div>
			)}
			{work?.kind === "stopped" && waiting > 0 && (
				<div className="waiting" role="status">
					{waiting === 1
						? "1 message waits. It follows"
						: `${waiting} messages wait. They follow`}{" "}
					after your next message, or Resume.
				</div>
			)}
			{!revision && mode === "When it has time" && (
				<div className="waiting">Goes when it has time, while Rig is open</div>
			)}
			{tooLong && <div role="status">Message exceeds 64 KiB</div>}
			{writing.warning && <div role="status">{writing.warning}</div>}
			{props.children}
			{shots.tray}
			<textarea
				rows={1}
				ref={field}
				onFocus={(event) => {
					// A short node panel can scroll the whole composer below the history.

					event.currentTarget
						.closest(".here .write-box")
						?.scrollIntoView(withinPanel);
				}}
				aria-label="Message"
				{...shots.field}
				placeholder={`Write to ${conversation.name}`}
				onKeyDown={(e) => {
					if (
						e.key !== "Enter" ||
						e.shiftKey ||
						e.nativeEvent.isComposing ||
						e.keyCode === 229
					)
						return;
					e.preventDefault();
					if (!e.repeat) send();
				}}
			/>
			<div className="write-actions">
				{!revision &&
					(["Now", "When it has time"] as const).map((label) => (
						<button
							type="button"
							key={label}
							aria-pressed={mode === label}
							onClick={() => {
								writing.chooseMode(label);
								field.current?.focus();
							}}
						>
							{label}
						</button>
					))}
				<div className="write-end">
					{work && (
						<button
							type="button"
							key={JSON.stringify([work, writing.change])}
							disabled={disabled}
							onClick={() =>
								act({
									kind: work.kind === "stopped" ? "resume" : "stop",
									turn: work.turn,
								})
							}
						>
							{work.kind === "stopped"
								? "Resume"
								: work.kind === "stopping"
									? "Stopping…"
									: "Stop"}
						</button>
					)}
					<RowAction
						className="write-send"
						key={JSON.stringify([mode, draft, revision?.waiting])}
						disabled={sendDisabled}
						onClick={revision && !revision.waiting ? revision.keep : send}
					>
						{!revision
							? "Send"
							: revision.waiting
								? "Save changes"
								: revision.other
									? "Append to draft"
									: "Keep as draft"}
					</RowAction>
				</div>
			</div>
		</div>
	);
}
