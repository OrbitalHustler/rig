import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Workspace } from "../workspace";
import { writing } from "../writing/session";
import type { Click, Navigate, PilotChange, SeeEvent } from "./contract";
import { Dashboard } from "./Dashboard";
import { type See, watch } from "./see";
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
			setNotice("Conversation unavailable. Check All conversations.");
			return;
		}
		if (row.provider === "codex") {
			if ("attempt" in target && typeof target.attempt === "string")
				writing.for(row.key).target = target.attempt;
			workspace.middle(row.key, mode === "background");
			if (!workspace.navigation.dashboard) origin.current = from;
		} else {
			const reply = await workspace.conversation(null, {
				action: "open",
				key: row.key,
			});
			setNotice(
				reply?.message ?? (reply ? "" : "Could not open the terminal."),
			);
		}
	};
	return (
		<div className="see-dashboard" hidden={!visible}>
			{notice && <div role="alert">{notice}</div>}
			{snapshot?.pilotChanges?.length ? (
				<section className="pilot-changes" aria-label="Pilot changes">
					{snapshot.pilotChanges.map((change) => (
						<ChangePilot
							key={change.request}
							change={change}
							see={see}
							open={open}
						/>
					))}
				</section>
			) : null}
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
			<Dashboard
				directory={
					<button
						type="button"
						className="directory-link"
						onClick={() => workspace.showConversations()}
					>
						All conversations
					</button>
				}
				snapshot={snapshot}
				people={see.snapshot?.rows}
				hasIssues={!!snapshot?.issues?.length}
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
	async function decide(accept: boolean, clicks: number) {
		if (clicks > 1) return;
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
					Move {chat(change.worker)} from {chat(change.current)} to{" "}
					{chat(change.proposed)}?
				</div>
				<div className="pilot-why">{change.why}</div>
				{error && <div role="alert">{error}</div>}
			</div>
			<div className="pilot-actions">
				<button
					type="button"
					disabled={pending || !see.available}
					onClick={(event) => decide(false, event.detail)}
				>
					Keep pilot
				</button>
				<button
					type="button"
					disabled={pending || !see.available}
					onClick={(event) => decide(true, event.detail)}
				>
					Change pilot
				</button>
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
			<button
				type="button"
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
			</button>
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
			<button
				type="button"
				disabled={saving || !see.available}
				onClick={async (event) => {
					if (event.detail > 1) return;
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
			</button>
			{message && (
				<span className="undo-error" role="alert">
					{message}
				</span>
			)}
		</>
	);
}

export function SeeHistory({
	id,
	connected,
}: {
	id: string;
	connected: boolean;
}) {
	const [events, setEvents] = useState<SeeEvent[]>();
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (!connected) return;
		const reader = watch(
			window.pages.onDashboard,
			() => window.pages.seeHistory(id),
			(next) => {
				if (next) setEvents(next);
				setFailed(!next);
			},
		);
		return reader.stop;
	}, [connected, id]);
	return (
		<>
			{(!connected || failed) && (
				<p role="status">
					Conversation history unavailable.{" "}
					{events?.length ? "Showing earlier events." : ""}
				</p>
			)}
			{events?.map((e) => (
				<div key={`${e.history}:${e.event}`} className="see-event">
					<strong>{e.message ?? e.event}</strong> · {e.actor} ·{" "}
					{new Date(e.at * 1000).toLocaleString()}
				</div>
			))}
		</>
	);
}
