import { useEffect } from "react";
import { watch } from "../dashboard/see";
import type { Turn } from "../turns";
import { Composer, Delivery } from "./Composer";
import type { Attempt, Writing } from "./contract";
import type { DeliveryState } from "./generated";
import { writing } from "./session";
import "./panel.css";

const label: Record<DeliveryState, Attempt["state"]> = {
	sending: "Sending…",
	queued: "Queued",
	checking: "Checking…",
	refused: "Not sent",
	unknown: "This may not have arrived",
};
export function useWriting(id: string, name: string, connected: boolean) {
	const editor = window.pages.act ? writing.for(id) : null;
	useEffect(() => {
		if (!editor || !connected) return;
		const reader = watch(
			window.pages.onDashboard,
			() => editor.read(),
			() => {},
		);
		return reader.stop;
	}, [editor, connected]);
	if (!editor) return null;
	const s = editor.snapshot;
	const current =
		connected &&
		editor.available &&
		s?.current &&
		!editor.busy &&
		!editor.sending;
	const controls: Writing = {
		draft: editor.draft,
		sending: !!editor.sending,
		change: s?.change,
		queued: s?.attempts.filter((a) => a.state === "queued").length ?? 0,
		work: s?.work ?? null,
		requests:
			s?.requests.map((r) =>
				r.kind === "terminal"
					? r
					: {
							...r,
							environmentId: r.environmentId ?? undefined,
							reason: r.reason ?? undefined,
							networkApprovalContext: r.networkApprovalContext ?? undefined,
						},
			) ?? [],
		warning:
			!connected || !editor.available
				? "Writing unavailable. Checking for updates…"
				: s?.warning || editor.warning || undefined,
		act: (_, action) => editor.act(action, s?.change),
	};
	return {
		change: s?.change,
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

export function WriteBox({ panel }: { panel: Panel }) {
	return panel.editor.snapshot ? (
		<Composer {...panel.props} />
	) : (
		<p role="status">{panel.props.writing.warning}</p>
	);
}

export function Outgoing({ panel, turns }: { panel: Panel; turns: Turn[] }) {
	const { editor, props } = panel;
	const shown = new Map(
		turns.flatMap((t) =>
			t.messages.flatMap((m) =>
				m.role === "user" && m.clientId
					? [[m.clientId, m.texts.join("\n")] as const]
					: [],
			),
		),
	);
	return (
		<>
			{editor.snapshot?.attempts.map((a) =>
				shown.get(a.client) === a.text ? null : (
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
					/>
				),
			)}
			{editor.sending && (
				<div className="outgoing">
					<div>{editor.sending}</div>
					<small>{editor.failed ? "Checking…" : "Sending…"}</small>
				</div>
			)}
		</>
	);
}
