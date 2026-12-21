import { useState } from "react";

export type Setting = {
	version: string;
	enabled: boolean;
	off?: boolean;
	held: boolean;
	running: boolean;
	online: boolean;
	observed: number;
	attempt?: string;
	failed: boolean;
};

const consent =
	"Enable automatic journaling for this conversation? Rig Core runs even with the desktop closed. It checks for 5 new completed turns or 5 minutes idle with new work. It sends Codex read-only text from completed turns since the last published entry, including earlier and quiet turns. It catches up when you enable or resume it, or when Core restarts. Checks may combine turns or miss unavailable history. Incomplete history or large excerpts (128 KiB limit) can block review. Each review can count toward your Codex usage even when no entry appears. Pause stops future reviews. Admitted work may finish.";

export function Automatic({
	id,
	state,
	refresh,
}: {
	id: string;
	state?: Setting;
	refresh: () => void;
}) {
	const [saving, save] = useState(false);
	const [failed, fail] = useState(false);
	if (!state)
		return (
			<div className="journal-auto">Refresh to check automatic status.</div>
		);
	const uncertain = state.held && !state.running;
	async function set(mode: "enable" | "pause" | "resolve") {
		if (!state || saving || !window.pages.journalAuto) return;
		if (mode === "enable" && !window.confirm(consent)) return;
		if (
			mode === "resolve" &&
			!window.confirm(
				"Clear the uncertain review and leave automation paused? Codex may already have charged for it. A retry can count toward your usage again.",
			)
		)
			return;
		save(true);
		try {
			await window.pages.journalAuto(id, {
				mode,
				version: state.version,
				attempt: state.attempt,
			});
			fail(false);
		} catch {
			fail(true);
		} finally {
			save(false);
			refresh();
		}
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
				<button type="button" disabled={saving} onClick={() => set("pause")}>
					Pause
				</button>
			)}
			{uncertain ? (
				<>
					<span>
						Review unconfirmed. Automatic retries blocked. Codex usage may
						apply.
					</span>
					<button
						type="button"
						disabled={saving}
						onClick={() => set("resolve")}
					>
						Resolve…
					</button>
				</>
			) : (
				!state.enabled &&
				!state.running && (
					<button type="button" disabled={saving} onClick={() => set("enable")}>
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
			{failed && (
				<span role="alert">Change unconfirmed. Check the saved setting.</span>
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
