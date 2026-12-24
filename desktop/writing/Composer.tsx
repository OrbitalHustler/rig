import { useRef, useState } from "react";
import type { Conversation } from "../dashboard/contract";
import type { Action, Attempt, Mode, Request, Writing } from "./contract";
import "./writing.css";

type Props = { conversation: Conversation; writing: Writing };
function ready({ conversation, writing }: Props) {
	return conversation.watch === "current" && writing.work?.kind !== "stopping";
}

function Delivery({ attempt, ...props }: Props & { attempt: Attempt }) {
	const [confirm, setConfirm] = useState(false);
	const uncertain = attempt.state === "This may not have arrived";
	const held =
		attempt.state === "Queued" && props.writing.work?.kind === "stopped";
	return (
		<div className="read-message outgoing" data-voice="user">
			<div>{attempt.text}</div>
			<small>
				{held ? "Waiting for you" : attempt.state} · {attempt.mode}
			</small>
			{held && (
				<button
					className="remove-queued"
					type="button"
					disabled={!ready(props) || attempt.removing}
					onClick={() =>
						props.writing.act(props.conversation.id, {
							kind: "remove",
							attempt: attempt.id,
						})
					}
				>
					{attempt.removing ? "Removing…" : "Remove"}
				</button>
			)}
			{attempt.warning && <div>{attempt.warning}</div>}
			{(uncertain || attempt.state === "Not sent") && (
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
						disabled={!ready(props)}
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
export function Outgoing(props: Props) {
	return (
		<div aria-live="polite">
			{props.writing.attempts.map((attempt) => (
				<Delivery key={attempt.id} {...props} attempt={attempt} />
			))}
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
function Permission({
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
					<button
						type="button"
						className="write-send"
						disabled={disabled || request.answering}
						onClick={() =>
							act({ kind: "answer", key: request.key, decision: "accept" })
						}
					>
						Allow
					</button>
				)}
				<button
					type="button"
					disabled={disabled || request.answering}
					onClick={() =>
						act({ kind: "answer", key: request.key, decision: "decline" })
					}
				>
					Deny
				</button>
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
export function Composer(props: Props) {
	const { conversation, writing } = props;
	const { work, draft, requests } = writing;
	const [mode, setMode] = useState<Mode>("Now");
	const field = useRef<HTMLTextAreaElement>(null);
	const disabled = !ready(props);
	const act = (action: Action) => writing.act(conversation.id, action);
	const turn = conversation.turn;
	const waiting = writing.attempts.filter((a) => a.state === "Queued").length;
	function send() {
		if (disabled || !draft.trim()) return;
		act({ kind: "send", turn, text: draft, mode });
		setMode("Now");
		field.current?.focus();
	}
	return (
		<div className="composer">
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
			{writing.warning && <div role="status">{writing.warning}</div>}
			<textarea
				rows={1}
				ref={field}
				aria-label="Message"
				placeholder={`Write to ${conversation.name}`}
				value={draft}
				onChange={(e) => act({ kind: "edit", text: e.currentTarget.value })}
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
				{(["Now", "When it has time"] as const).map((label) => (
					<button
						type="button"
						key={label}
						aria-pressed={mode === label}
						onClick={() => {
							setMode(label);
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
							key={JSON.stringify(work)}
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
					<button
						type="button"
						className="write-send"
						key={JSON.stringify([turn, mode, draft])}
						disabled={disabled || !draft.trim()}
						onClick={send}
					>
						Send
					</button>
				</div>
			</div>
		</div>
	);
}
