import { useState } from "react";
import type { ReaderStatus } from "./dashboard/contract";
import type { See } from "./dashboard/see";
import { Stamp } from "./date";
import "./handover.css";

const count = new Intl.NumberFormat();

export function ReaderSetting({ see }: { see: See }) {
	const state = see.snapshot?.reader;
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	if (!state) return null;
	const { enabled, input, cached, output, unknown, calls, delivered } = state;
	async function change() {
		if (
			!enabled &&
			!window.confirm(
				"Turn on summaries for all Codex chats? After new activity, Rig sends Codex up to 12 recent turns of message text and a first message for naming. This uses your Codex allowance even with the window closed. Started requests may finish after you switch it off.",
			)
		)
			return;
		setBusy(true);
		const result = await see.summaries(!enabled);
		setBusy(false);
		setError(
			result === "applied"
				? ""
				: result === "unknown"
					? "Change unconfirmed. Check the switch again."
					: "Could not save. Try again.",
		);
	}
	return (
		<section className="reader-setting">
			<button
				disabled={busy || !see.available}
				type="button"
				role="switch"
				aria-checked={enabled}
				onClick={change}
			>
				Summaries for all chats<span>{enabled ? "On" : "Off"}</span>
			</button>
			<p
				title={`${calls} ${calls === 1 ? "request" : "requests"} · ${count.format(input)} input tokens (${count.format(cached)} cached) · ${count.format(output)} output tokens`}
			>
				Today: {delivered} {delivered === 1 ? "summary" : "summaries"}
			</p>
			{!!state.pending?.length && <p>{state.pending.length} queued</p>}
			{!!state.incomplete?.length && (
				<p>{state.incomplete.length} without a result</p>
			)}
			{unknown > 0 && <p>{unknown} without a usage report</p>}
			{error && <p role="status">{error}</p>}
		</section>
	);
}

export function Handover({
	reader,
	number,
	jump,
}: {
	reader?: ReaderStatus;
	number: string;
	jump: (turn: string) => void;
}) {
	const lines = reader?.lines[number];
	if (!reader?.enabled && !lines) return null;
	const labels = { outcome: "What came out", needs: "Needs you", next: "Next" };
	return (
		<section className="handover" aria-label="Chat summary">
			{lines ? (
				(["outcome", "needs", "next"] as const).map((k) => {
					const line = lines[k];
					return (
						line && (
							<button
								key={k}
								type="button"
								className={k}
								onClick={() => jump(line.turn)}
								title={line.text}
							>
								<span>{labels[k]}</span>
								<bdi>{line.text}</bdi>
								<Stamp at={line.at * 1000} mode="day" />
							</button>
						)
					);
				})
			) : (
				<span>
					{reader?.pending?.includes(number)
						? "Waiting to summarize"
						: reader?.incomplete?.includes(number)
							? "No summary available yet"
							: "Summary after new activity"}
				</span>
			)}
			{lines?.partial && <small>Recent turns only</small>}
		</section>
	);
}
