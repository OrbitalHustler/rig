import { useState } from "react";
import { openMode } from "../dashboard/contract";
import { Stamp } from "../date";
import type { Conversation, Workspace } from "../workspace";
import "./home.css";

export type Change =
	| { action: "create"; node: number; rig: string }
	| {
			action: "move";
			rig: string;
			node: number | null;
			previous: number | null;
			main: boolean;
	  }
	| {
			action: "choose";
			node: number;
			rig: string | null;
			previous: string | null;
	  }
	| { action: "lockNode"; node: number; locked: boolean }
	| { action: "lockChat"; rig: string; locked: boolean }
	| {
			action: "rename";
			rig: string;
			previous: string | null;
			title: string;
			locked: boolean;
	  };

export function useChange() {
	const [busy, wait] = useState(false);
	const [error, report] = useState("");
	async function apply(change: Change) {
		wait(true);
		report("");
		try {
			if (await window.pages.organize(change)) return true;
			report("This changed elsewhere. Check the current value.");
		} catch {
			report("Change unconfirmed. Check the current value before retrying.");
		} finally {
			wait(false);
		}
		return false;
	}
	return { busy, error, apply };
}

function label(r: Conversation) {
	return `${r.name ?? (r.provider === "claude" ? "Claude" : "Codex")} #${r.number}`;
}

export function MainChat({
	workspace,
	node,
	disabled,
}: {
	workspace: Workspace;
	node: number;
	disabled: boolean;
}) {
	const residents = workspace.conversations.filter(
		(r) => r.home === node && (r.bound || r.ready || r.main),
	);
	const main = residents.find((r) => r.main);
	const { busy, error, apply } = useChange();
	if (!residents.length || (residents.length === 1 && main)) return null;
	return (
		<div className="main-chat">
			<span>Main conversation</span>
			<select
				aria-label="Main conversation"
				disabled={disabled || busy}
				value={main?.key ?? ""}
				onChange={(e) =>
					void apply({
						action: "choose",
						node,
						rig: e.target.value || null,
						previous: main?.key ?? null,
					})
				}
			>
				<option value="">None</option>
				{residents.map((r) => (
					<option value={r.key} key={r.key}>
						{label(r)}
					</option>
				))}
			</select>
			{main && (
				<button
					type="button"
					onClick={(e) => workspace.openChat(main.key, openMode(e))}
					disabled={disabled || !(main.bound || main.ready)}
				>
					{main.bound || main.ready ? "Open" : "Launch uncertain"}
				</button>
			)}
			{error && <small role="alert">{error}</small>}
		</div>
	);
}
export function NodeSummary({
	workspace,
	node,
	disabled,
}: {
	workspace: Workspace;
	node: number;
	disabled: boolean;
}) {
	const saved = workspace.reviews[node];
	const [busy, wait] = useState(false);
	const [error, report] = useState("");
	async function refresh() {
		wait(true);
		report("");
		try {
			if (!(await workspace.saveBeforeReading())) throw Error("Save failed");
			if (!(await window.pages.refreshNode(node)))
				report("This node changed. Refresh again to include the latest work.");
		} catch {
			report(
				"Couldn’t confirm the summary. Check the saved note and Codex connection.",
			);
		} finally {
			wait(false);
		}
	}
	return (
		<div className="node-summary">
			{saved && <p>{saved.text}</p>}
			<div className="summary-actions">
				<button
					type="button"
					disabled={disabled || busy || !workspace.canManage}
					title="Use Codex once with the saved note, prior summary and new contributions"
					onClick={refresh}
				>
					{busy ? "Summarizing…" : saved ? "Refresh summary" : "Summarize node"}
				</button>
				{saved && (
					<>
						<span>
							Updated <Stamp at={saved.at * 1000} />
						</span>
						{saved.more && <span>More contributions</span>}
					</>
				)}
			</div>
			{error && <p role="alert">{error}</p>}
		</div>
	);
}
