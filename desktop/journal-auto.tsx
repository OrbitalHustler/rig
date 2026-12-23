import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { Change, JournalSettings, Setting } from "./journal-settings";

export function Automatic({
	id,
	state,
	settings,
	refresh,
}: {
	id: string;
	state?: Setting;
	settings: JournalSettings;
	refresh: () => void;
}) {
	if (settings.changing(id))
		return <div className="journal-auto">Confirming journal setting…</div>;
	if (!state)
		return (
			<div className="journal-auto">Refresh to check automatic status.</div>
		);
	const uncertain = state.held && !state.running;
	function set(mode: Change["mode"]) {
		if (state && settings.save(id, mode, state)) refresh();
	}
	return (
		<div className="journal-auto">
			<span aria-live="polite">
				{state.off
					? "Automatic off"
					: state.enabled
						? "Automatic on"
						: "Automatic paused"}
				{state.online ? " · Core online" : " · Core unavailable"}
				{state.running ? " · Reviewing…" : ""}
			</span>
			{state.enabled && (
				<button type="button" onClick={() => set("pause")}>
					Pause
				</button>
			)}
			{uncertain ? (
				<>
					<span>
						Review unconfirmed. Automatic retries blocked. Codex usage may
						apply.
					</span>
					<button type="button" onClick={() => set("resolve")}>
						Resolve…
					</button>
				</>
			) : (
				!state.enabled &&
				!state.running && (
					<button type="button" onClick={() => set("enable")}>
						{state.off ? "Enable…" : "Resume…"}
					</button>
				)
			)}
			{state.enabled && !uncertain && (
				<span>
					{state.online
						? "Uses Codex."
						: "Saved. Checks resume when Core connects."}{" "}
					Started reviews may finish.
				</span>
			)}
			{state.failed && state.enabled && !state.held && (
				<span>
					Check failed. History may be unavailable, incomplete or over the
					limit.
				</span>
			)}
		</div>
	);
}

const actions = { pause: "Pause", enable: "Enable", resolve: "Resolve" };

function describe(saved: Setting | null | undefined) {
	if (saved === undefined) return { message: "Checking the saved setting…" };
	if (!saved)
		return {
			message:
				"Couldn’t read the setting. Automatic reviews may still run and use Codex after you close Rig.",
			accept: "Leave unconfirmed",
		};
	if (saved.off)
		return { message: "Automatic journaling is off.", accept: "Keep off" };
	return saved.enabled
		? {
				message:
					"Automatic journaling is on. Reviews can use Codex even after you close the window.",
				accept: "Keep enabled",
			}
		: {
				message:
					"Automatic journaling is paused. A review already in progress can finish.",
				accept: "Keep paused",
			};
}

function recovery(change: Change, saved: Setting) {
	switch (change.mode) {
		case "pause":
			return saved.enabled ? "retry" : "confirmed";
		case "enable":
			if (saved.enabled) return "confirmed";
			return saved.version === change.version && !saved.held
				? "retry"
				: "changed";
		case "resolve":
			if (!saved.held && !saved.enabled) return "confirmed";
			return saved.held &&
				!saved.running &&
				saved.attempt === change.attempt &&
				saved.version === change.version
				? "retry"
				: "changed";
	}
}

export function JournalRecovery({
	id,
	number,
	change,
	settings,
}: {
	id: string;
	number?: number;
	change: Change;
	settings: JournalSettings;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const [saved, setSaved] = useState<Setting | null>();
	useLayoutEffect(() => {
		const dialog = ref.current;
		dialog?.showModal();
		return () => dialog?.close();
	}, []);
	// Main only accepts fresh reads after the close veto. Each dialog is
	// keyed to its conversation and never infers success from a lost reply.
	const check = useCallback(async () => {
		setSaved(undefined);
		setSaved(await window.pages.journalAuto(id).catch(() => null));
	}, [id]);
	useEffect(() => {
		void check();
	}, [check]);
	const outcome = saved && recovery(change, saved);
	const { message, accept } = describe(saved);
	return (
		<dialog
			ref={ref}
			className="confirm-delete journal-recovery"
			aria-labelledby="journal-problem"
			aria-describedby="journal-result"
			onCancel={(event) => event.preventDefault()}
		>
			<h1 id="journal-problem">
				{outcome === "confirmed"
					? "Journal setting confirmed"
					: `${actions[change.mode]} unconfirmed`}
			</h1>
			<strong>Codex #{number ?? id} · Automatic journal</strong>
			<p id="journal-result" aria-live="polite">
				{message}
				{saved?.held &&
					!saved.running &&
					" A previous review is still unconfirmed."}
			</p>
			<div className="choices">
				<button type="button" disabled={saved === undefined} onClick={check}>
					Check again
				</button>
				{accept && (
					<button type="button" onClick={() => settings.acknowledge(id)}>
						{outcome === "confirmed" ? "Done" : accept}
					</button>
				)}
				{saved && outcome === "retry" && (
					<button
						className="keep"
						type="button"
						onClick={() => settings.save(id, change.mode, saved)}
					>
						Retry {change.mode}
					</button>
				)}
			</div>
		</dialog>
	);
}
