import { useLayoutEffect, useRef, useState } from "react";
import { RowAction } from "../RowAction";
import type { Workspace } from "../workspace";
import { ForYou } from "../writing/Mail";
import { replyFocus, writing } from "../writing/session";
import type { Click, Navigate, PilotChange } from "./contract";
import { Dashboard } from "./Dashboard";
import type { See } from "./see";
import { label } from "./TeamCard";
import "./inbox.css";

const seconds = () => Math.floor(Date.now() / 1000);
export function Inbox({ workspace, see }: { workspace: Workspace; see: See }) {
	const [now, setNow] = useState(seconds);
	const [notice, setNotice] = useState("");
	const origin = useRef<{ element: Element | null; selector: string } | null>(
		null,
	);
	const visible = workspace.navigation.dashboard;
	const snapshot = workspace.dashboard;
	useLayoutEffect(() => {
		if (!visible) return;
		if (origin.current) {
			const { element, selector } = origin.current;
			const link =
				element instanceof HTMLElement && element.isConnected
					? element
					: document.querySelector<HTMLElement>(selector);
			const target =
				link ?? document.querySelector<HTMLElement>(".see-dashboard .db-list");
			target?.focus({ preventScroll: true });
			link?.scrollIntoView({ block: "nearest" });
		}
		origin.current = null;
		setNow(seconds());
		const tick = setInterval(() => setNow(seconds()), 30000);
		return () => clearInterval(tick);
	}, [visible]);
	const open: Navigate = async (target, mode) => {
		setNotice("");
		const from = {
			element: document.activeElement,
			selector: `.see-dashboard a[href="#${target.kind}/${CSS.escape(target.id)}"]`,
		};
		if (target.kind === "node") {
			const page = workspace.pages.find((p) => String(p.id) === target.id);
			if (!page) return setNotice("Page unavailable. Check the page tree.");
			workspace.select(page.id, mode === "background");
			if (!workspace.navigation.dashboard) origin.current = from;
			return;
		}
		const row = workspace.conversations.find(
			(r) => r.bound && String(r.number) === target.id,
		);
		if (!row) {
			if (snapshot?.launching?.[target.id]) return workspace.panel(null);
			setNotice("Conversation unavailable. Check All conversations.");
			return;
		}
		if ("attempt" in target && typeof target.attempt === "string")
			writing.for(row.key).target = target.attempt;
		workspace.middle(row.key, mode === "background");
		if (!workspace.navigation.dashboard) origin.current = from;
	};
	return (
		<div className="see-dashboard" hidden={!visible}>
			{notice && <div role="alert">{notice}</div>}
			<div className="dashboard-requests">
				{snapshot?.issues?.length ? (
					<section className="delivery-issues" aria-label="Unresolved delivery">
						{snapshot.issues.map((issue) => (
							<button
								key={issue.attempt}
								type="button"
								onClick={() => open({ ...issue, kind: "conversation" })}
							>
								{issue.name} · Check delivery
							</button>
						))}
					</section>
				) : null}
			</div>
			<Dashboard
				snapshot={snapshot}
				people={see.snapshot?.rows}
				hasIssues={!!snapshot?.issues?.length}
				requests={(id) => {
					const questions =
						snapshot?.messages?.filter((m) => m.sender === id) ?? [];
					const decisions =
						snapshot?.pilotChanges?.filter((c) => c.worker.id === id) ?? [];
					if (!questions.length && !decisions.length) return null;
					const sender = workspace.conversations.find(
						(r) => String(r.number) === id,
					);
					return (
						<div className="db-requests">
							{questions.map((message) => (
								<ForYou
									key={message.requestId}
									message={message}
									now={now}
									sender={sender?.key}
									reply={async () => {
										if (!sender) return "Conversation unavailable.";
										const writer = writing.for(sender.key);
										if (!writer.snapshot && !(await writer.read()))
											return "Cannot open the draft. Try again.";
										if (
											!workspace.canNavigate ||
											!workspace.navigation.dashboard
										)
											return "Open Conversations to reply.";
										if (!writer.selectReply(message, replyFocus))
											return "Finish or cancel your other reply first.";
										workspace.journal(sender.key, false);
										open({
											kind: "conversation",
											id,
											name:
												sender.name ??
												(sender.provider === "claude" ? "Claude" : "Codex"),
										});
									}}
								/>
							))}
							{decisions.map((change) => (
								<ChangePilot
									key={change.request}
									change={change}
									see={see}
									open={open}
								/>
							))}
						</div>
					);
				}}
				pausedGoal={(id) => {
					const paused = snapshot?.pausedGoals?.[id];
					return paused && <ContinueGoal key={paused.goal} {...paused} />;
				}}
				checkLaunch={
					workspace.directory.some((row) => !row.bound)
						? () => workspace.panel(null)
						: undefined
				}
				now={now}
				open={open}
				act={(click) => see.act(click)}
				space={workspace.all ? undefined : workspace.current.choice.name}
				resume={async ({ id, turn, history }) => {
					const chat = workspace.conversations.find(
						(r) => r.bound && String(r.number) === id,
					);
					if (!chat || !see.available) return "Conversation unavailable.";
					try {
						const reply = await window.pages.act(chat.key, {
							kind: "resume",
							turn,
							change: history,
							client: crypto.randomUUID(),
						});
						if (reply?.outcome !== "applied")
							return reply?.message || "Check the refreshed list.";
					} finally {
						void see.refresh();
					}
				}}
				connected={see.available}
			/>
			{see.snapshot && (
				<WakeControl see={see} paused={see.snapshot.wakesPaused} />
			)}
		</div>
	);
}

function ChangePilot({
	change,
	see,
	open,
}: {
	change: PilotChange;
	see: See;
	open: Navigate;
}) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const chat = (row: PilotChange["worker"]) => (
		<button
			type="button"
			className="pilot-link"
			onClick={() => open({ ...row, kind: "conversation" })}
		>
			{label(row)}
		</button>
	);
	async function decide(accept: boolean) {
		setError("");
		setPending(true);
		const result = await see.pilotChange(change.request, accept);
		if (typeof result === "object") setError(result.error);
		else if (result === "unknown")
			setError("No confirmation. Check the team before trying again.");
		else if (result === "failed")
			setError("Could not save the change. Try again.");
		setPending(false);
	}
	return (
		<div className="pilot-choice" data-request={change.request}>
			<div>
				<div>
					<strong>Change pilot</strong> from {chat(change.current)} to{" "}
					{chat(change.proposed)}?
				</div>
				<div className="pilot-why">{change.why}</div>
				{error && <div role="alert">{error}</div>}
			</div>
			<div className="pilot-actions">
				<RowAction
					disabled={pending || !see.available}
					onClick={() => decide(false)}
				>
					Keep pilot
				</RowAction>
				<RowAction
					className="primary-choice"
					disabled={pending || !see.available}
					onClick={() => decide(true)}
				>
					Change pilot
				</RowAction>
			</div>
		</div>
	);
}

function ContinueGoal({
	rig,
	goal,
	objective,
}: {
	rig: string;
	goal: string;
	objective: string;
}) {
	const [state, setState] = useState("");
	return (
		<div className="db-continue">
			<span>{objective}</span>
			<RowAction
				disabled={!!state}
				onClick={async () => {
					setState("Continuing…");
					const reply = await window.pages
						.act(rig, { kind: "continueGoal", goal })
						.catch(() => undefined);
					if (reply?.outcome !== "applied")
						setState(reply?.message ?? "Check the goal in Codex.");
				}}
			>
				Continue goal
			</RowAction>
			{state && <span role="status">{state}</span>}
		</div>
	);
}

function WakeControl({ see, paused }: { see: See; paused: boolean }) {
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState("");
	return (
		<div className="wake-control" data-paused={paused}>
			<span role="status">
				{message || (paused ? "Automatic wakes paused" : "")}
			</span>
			<button
				type="button"
				disabled={saving || !see.available}
				title="Applies to all automatic wakes. Running work continues."
				onClick={async () => {
					setSaving(true);
					const reply = await see.pauseWakes(!paused);
					setMessage(
						reply === "applied"
							? ""
							: reply === "failed"
								? "Could not save. Try again."
								: "Change unconfirmed. Check the refreshed state.",
					);
					setSaving(false);
				}}
			>
				{paused ? "Resume wakes" : "Pause wakes"}
			</button>
		</div>
	);
}

export function AwayUndo({ see, click }: { see: See; click: Click }) {
	const [message, setMessage] = useState("");
	const [saving, setSaving] = useState(false);
	return (
		<>
			<RowAction
				disabled={saving || !see.available}
				onClick={async () => {
					setSaving(true);
					const result = await see.act(click);
					setMessage(
						result === "applied"
							? ""
							: result === "stale"
								? "Conversation changed."
								: result === "failed"
									? "Could not save Undo."
									: "Undo unconfirmed. Check the refreshed list.",
					);
					setSaving(false);
				}}
			>
				Undo
			</RowAction>
			{message && (
				<span className="undo-error" role="alert">
					{message}
				</span>
			)}
		</>
	);
}
