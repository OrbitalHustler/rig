import { type ReactNode, useReducer, useState } from "react";
import type { Navigate, Target } from "../dashboard/contract";
import { Marks } from "../marks";
import { useScreenshots } from "../Screenshots";
import "./page.css";
import { type Choice, Models, useSelection } from "./Models";

export type Start = {
	choice?: Choice;
	key: string;
	node: string;
	text: string;
	acknowledged: string[];
};
export type Result =
	| { started: Target }
	| { refused: string }
	| { pending: string[] }
	| null;
export type Launch = (request: Start, check: boolean) => Promise<Result>;

export type Draft = {
	choice?: Choice;
	key?: string;
	edit?: (text: string) => void;
	uncertain?: Start;
	text: string;
	error?: string;
	pending?: string[];
	busy?: Promise<Result>;
	changed: () => void;
};
export function Starter({
	draft,
	node,
	open,
	launch,
}: {
	node: Target;
	open: Navigate;
	launch: Launch;
	draft?: Draft;
}) {
	const [, refresh] = useReducer((n) => n + 1, 0);
	const [local] = useState<Draft>(() => ({ text: "", changed: refresh }));
	const form = draft ?? local;
	const { choice, ready } = useSelection(
		node.id,
		form.uncertain?.choice ?? form.choice,
	);
	const { text, error, busy, uncertain, pending = [] } = form;
	const shots = useScreenshots(
		node.id,
		text,
		(value) => {
			if (form.edit) form.edit(value);
			else form.text = value;
			form.error = undefined;
			form.pending = undefined;
			form.changed();
		},
		!!busy || !!uncertain,
	);
	async function send() {
		if (busy || shots.pending || !text.trim() || (!ready && !uncertain)) return;
		const request = uncertain ?? {
			choice,
			key: form.key ?? crypto.randomUUID(),
			text,
			node: node.id,
			acknowledged: pending,
		};
		form.error = undefined;
		form.busy = launch(request, !!uncertain).catch(() => null);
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
		else {
			form.text = "";
			form.choice = undefined;
			localStorage.removeItem(`rig.model.${node.id}`);
		}
		form.changed();
		if (result && "started" in result) open(result.started);
	}
	return (
		<form
			className="node-start"
			onSubmit={(e) => {
				e.preventDefault();
				void send();
			}}
		>
			{error && <div role="status">{error}</div>}
			{shots.tray}
			<textarea
				aria-label={
					node.name
						? `Start a conversation on ${node.name}`
						: "Start a conversation"
				}
				placeholder={
					node.name
						? `Start a conversation on ${node.name}`
						: "Start a conversation"
				}
				rows={1}
				{...shots.field}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
						e.preventDefault();
						if (!pending.length && !uncertain && !e.repeat) void send();
					}
				}}
			/>
			<Models
				initial={choice}
				onChoice={(c) => {
					form.choice = c;
					form.changed();
				}}
				key={node.id}
				node={node.id}
				disabled={!!busy || !!uncertain}
			/>{" "}
			<button
				type="submit"
				aria-label={
					pending.length || uncertain || busy ? undefined : "Send first message"
				}
				disabled={
					!!busy || shots.pending || !text.trim() || (!ready && !uncertain)
				}
			>
				{busy
					? "Checking…"
					: uncertain
						? "Check launch"
						: pending.length
							? "Start another"
							: "Send"}
			</button>
		</form>
	);
}
export function NodePage({
	heading,
	draft,
	node,
	open,
	launch,
	children,
}: {
	node: Target;
	open?: Navigate;
	heading?: ReactNode;
	launch?: Launch;
	draft?: Draft;
	children: ReactNode;
}) {
	return (
		<div className="node-page">
			<div className="node-copy">
				{heading ?? (
					<h2>
						{node.name}
						<Marks target={node} />
					</h2>
				)}
				{children}
			</div>
			{launch && open && (
				<Starter draft={draft} node={node} open={open} launch={launch} />
			)}
		</div>
	);
}
