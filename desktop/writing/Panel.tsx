import { useEffect } from "react";
import { watch } from "../dashboard/see";
import { useEditor } from "../frame/windows";

import { Composer, Delivery } from "./Composer";
import type { Attempt, Writing } from "./contract";
import type { DeliveryState } from "./generated";
import { writing } from "./session";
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
		draft: editor.draft,
		canSend,
		sending: !!editor.sending,
		change: s?.change,
		queued: s?.attempts.filter((a) => a.state === "queued").length ?? 0,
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
				: editor.warning || s?.warning || undefined,
		act: (_, action) => editor.act(action, s?.change),
	};
	return {
		change: s?.change,
		history: JSON.stringify([
			s?.change,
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

export function WriteBox({ panel }: { panel: Panel }) {
	const takeover = useEditor(`chat/${panel.editor.id}`);
	if (takeover)
		return (
			<div className="composer write-box">
				{takeover}
				<textarea aria-label="Message" readOnly value={panel.editor.draft} />
			</div>
		);
	return <Composer {...panel.props} loading={!panel.editor.snapshot} />;
}

export function Outgoing({
	panel,
	users,
}: {
	panel: Panel;
	users: { client: string | null; texts: string[] }[];
}) {
	const { editor, props } = panel;
	const shown = new Map(users.map((u) => [u.client, u.texts.join("\n")]));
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
