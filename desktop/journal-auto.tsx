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
	if (!state.held) return null;
	return (
		<div className="journal-auto">
			{state.running ? (
				"Reviewing…"
			) : (
				<>
					Review unconfirmed.{" "}
					<button
						type="button"
						onClick={() => {
							if (settings.save(id, "resolve", state)) refresh();
						}}
					>
						Resolve…
					</button>
				</>
			)}
		</div>
	);
}
function describe(saved: Setting | null | undefined) {
	if (saved === undefined) return { message: "Checking the review…" };
	if (!saved)
		return {
			message: "Could not check the review.",
			accept: "Leave unconfirmed",
		};
	return saved.held
		? {
				message: "The review is still unconfirmed.",
				accept: "Leave unconfirmed",
			}
		: { message: "The previous review is cleared.", accept: "Done" };
}
function recovery(change: Change, saved: Setting) {
	if (!saved.held) return "confirmed";
	return !saved.running &&
		saved.attempt === change.attempt &&
		saved.version === change.version
		? "retry"
		: "changed";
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
				{outcome === "confirmed" ? "Review cleared" : `Resolve unconfirmed`}
			</h1>
			<strong>Codex #{number ?? id} · Journal</strong>
			<p id="journal-result" aria-live="polite">
				{message}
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
