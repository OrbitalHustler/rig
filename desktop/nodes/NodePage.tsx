import { type ReactNode, useState } from "react";
import type { Navigate, Target } from "../dashboard/contract";
import { Marks } from "../marks";
import "./page.css";

export type Start = {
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

type Draft = { text: string; edit: (value: string) => void };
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
	const [local, setLocal] = useState("");
	const { text, edit } = draft ?? { text: local, edit: setLocal };
	const [error, report] = useState("");
	const [busy, wait] = useState(false);
	const [uncertain, keep] = useState<Start>();
	const [pending, confirm] = useState<string[]>([]);
	async function send() {
		if (busy || !text.trim()) return;
		const request = uncertain ?? {
			key: crypto.randomUUID(),
			text,
			node: node.id,
			acknowledged: pending,
		};
		wait(true);
		report("");
		const result = await launch(request, !!uncertain).catch(() => null);
		wait(false);
		keep(result ? undefined : request);
		confirm(result && "pending" in result ? result.pending : []);
		if (!result)
			return report(
				"Rig lost the reply. Check whether it started before sending again.",
			);
		if ("refused" in result) return report(result.refused);
		if ("pending" in result)
			return report(
				"An earlier launch is still pending. Start another conversation?",
			);
		edit("");
		open(result.started);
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
				readOnly={busy || !!uncertain}
				value={text}
				onChange={(e) => {
					edit(e.target.value);
					report("");
					confirm([]);
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
						e.preventDefault();
						if (!pending.length && !uncertain && !e.repeat) void send();
					}
				}}
			/>
			<button type="submit" disabled={busy || !text.trim()}>
				{busy
					? "Checking…"
					: uncertain
						? "Check launch"
						: pending.length
							? "Start another"
							: "Start"}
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
	open: Navigate;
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
			{launch && (
				<Starter draft={draft} node={node} open={open} launch={launch} />
			)}
		</div>
	);
}
