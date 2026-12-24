import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { SeeEvent } from "./dashboard/contract";
import { watch } from "./dashboard/see";
import { Icon } from "./icon";
import { Automatic } from "./journal-auto";
import type { JournalSettings, Setting } from "./journal-settings";
import { type Entry, PageEdit } from "./page-history";
import { revealOnResize } from "./reveal";
import { type Turn, Turns } from "./turns";
import "./journal.css";

export type JournalEntry = {
	from: number;
	to: number;
	firstTurnId: string;
	lastTurnId: string;
	fingerprint: string;
	timestampMs: number;
	body: string | null;
};
export type Snapshot = {
	observed: number;
	published: number;
	entries: JournalEntry[];
	edits?: Entry[];
};

export function range({ from, to }: JournalEntry) {
	return from + 1 === to ? `Turn ${to}` : `Turns ${from + 1}–${to}`;
}

export function Source({
	id,
	entry,
	back,
}: {
	id: string;
	entry: JournalEntry;
	back: () => void;
}) {
	const [turns, setTurns] = useState<Turn[] | null>();
	const button = useRef<HTMLButtonElement>(null);
	const read = useCallback(async () => {
		setTurns(undefined);
		try {
			const { turns } = await window.pages.journalSource(id, entry.to);
			// The bridge verifies the fingerprint. Never substitute cached chat history.
			setTurns(
				turns.length === entry.to - entry.from &&
					turns[0]?.id === entry.firstTurnId &&
					turns.at(-1)?.id === entry.lastTurnId
					? turns
					: null,
			);
		} catch {
			setTurns(null);
		}
	}, [id, entry]);
	useLayoutEffect(() => {
		button.current?.focus();
	}, []);
	useEffect(() => {
		void read();
	}, [read]);
	return (
		<>
			<div className="journal-tools">
				<button type="button" ref={button} onClick={back}>
					<Icon name="back" />
					Back to journal
				</button>
				<strong>{range(entry)}</strong>
			</div>
			<div className="history" aria-live="polite">
				{turns === undefined ? (
					<p>Reading source…</p>
				) : turns === null ? (
					<div role="alert">
						Exact source unavailable.{" "}
						<button type="button" onClick={read}>
							Retry
						</button>
					</div>
				) : (
					<Turns turns={turns} from={entry.from} />
				)}
			</div>
		</>
	);
}

const alerts = {
	tooLarge: "Nothing sent. The excerpt exceeds the journal input limit.",
	incomplete: "Nothing sent. The journal can’t skip incomplete turns.",
	unknown: "Generation couldn’t be confirmed. Refresh before trying again.",
};
const outcomes = {
	published: "New entry published.",
	quiet: "Reviewed without a new entry.",
	current: "No new completed turns to review.",
	...alerts,
};
type Outcome = keyof typeof outcomes;
export type JournalResult = Exclude<Outcome, "unknown">;
// Retain only the pending or unseen receipt across conversation switches.
const runs = new Map<string, Promise<Outcome>>();
async function generate(id: string): Promise<Outcome> {
	try {
		return (await window.pages.journalNow(id)).outcome;
	} catch {
		return "unknown";
	}
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const clock = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

const trackFocus = revealOnResize(":focus");

export const LinkAction = createContext<
	((key: { rig: string; to: number }) => React.ReactNode) | null
>(null);
function factLabel(e: SeeEvent) {
	switch (e.event) {
		case "Interrupted":
			return "Interrupted by you";
		case "Cut":
			return "Cut off";
		case "Done":
			return "Done by you";
		case "Goal":
			return e.message ?? "Goal changed";
		default:
			return e.event;
	}
}
export function Journal({
	number,
	connected,
	jump,
	id,
	settings,
}: {
	id: string;
	settings: JournalSettings;
	number: number | null;
	connected: boolean;
	jump: (turn: string) => void;
}) {
	const link = useContext(LinkAction);
	const [events, setEvents] = useState<SeeEvent[]>([]);
	const [unavailable, report] = useState(false);
	useEffect(() => {
		if (!connected || number === null) return;
		return watch(
			window.pages.onDashboard,
			() => window.pages.seeHistory(String(number)),
			(next) => {
				if (next) setEvents(next);
				report(!next);
			},
		).stop;
	}, [number, connected]);
	const changing = settings.changing(id);
	const [state, setState] = useState<Setting>();
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [revision, setRevision] = useState(1);
	const loading = revision > 0;
	const [failed, setFailed] = useState(false);
	const [outcome, setOutcome] = useState<Outcome>();
	const [source, open] = useState<JournalEntry>();
	const options = useId();
	const origin = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (!source && origin.current) {
			origin.current.focus({ preventScroll: true });
			origin.current.scrollIntoView({ block: "nearest" });
		}
	}, [source]);

	// Poll only the open panel. The saved observation includes quiet reviews.
	// A foreground refresh supersedes any in-flight sample.
	useEffect(() => {
		if (changing) {
			setState(undefined);
			setRevision(1);
			return;
		}
		let active = true;
		let timer: number;
		// A pending manual receipt delays the entry read, never saved controls.
		const run = runs.get(id);
		void run?.then((result) => {
			if (!active) return;
			runs.delete(id);
			setOutcome(result);
			setRevision((n) => n + 1);
		});
		async function sample() {
			const setting = await window.pages.journalAuto(id).catch(() => undefined);
			if (!active) return;
			setState(setting);
			// Page publications can arrive without a turn or a change notice.
			if (run) {
				timer = window.setTimeout(sample, 2000);
				return;
			}
			try {
				const next = await window.pages.journal(id);
				if (!active) return;
				if (!revision && next.observed !== snapshot?.observed)
					setOutcome(undefined);
				setSnapshot(next);
				setFailed(false);
			} catch {
				if (active) setFailed(true);
			} finally {
				if (active && revision) setRevision(0);
				else if (active) timer = window.setTimeout(sample, 2000);
			}
		}
		if (revision) void sample();
		else timer = window.setTimeout(sample, 2000);
		return () => {
			active = false;
			window.clearTimeout(timer);
		};
	}, [id, revision, snapshot?.observed, changing]);

	function refresh() {
		setFailed(false);
		setOutcome(undefined);
		setRevision((n) => n + 1);
	}
	function request() {
		if (
			runs.has(id) ||
			!window.confirm(
				"Generate a journal entry? Rig sends Codex a read-only excerpt of completed turns in this conversation since the last published entry, or from the start if there is none. This includes text already reviewed without an entry. Codex takes no actions. This may count toward your Codex usage.",
			)
		)
			return;
		runs.set(id, generate(id));
		refresh();
	}
	const timeline: {
		key: string;
		at: number | null;
		content: React.ReactNode;
	}[] = [];
	for (const event of events) {
		const { turn } = event;
		const body = (
			<>
				<strong>{factLabel(event)}</strong>
				{event.event !== "Goal" && event.message && (
					<span className="closing">{event.message}</span>
				)}
			</>
		);
		const at = event.at * 1000;
		timeline.push({
			key: `event/${event.history}/${event.position ?? event.event}`,
			at,
			content: (
				<div className="see-event">
					<time title={new Date(at).toLocaleString()}>{clock.format(at)}</time>
					{turn ? (
						<button
							type="button"
							onClick={() => jump(turn)}
							title="Show this turn in Chat"
						>
							{body}
						</button>
					) : (
						body
					)}
				</div>
			),
		});
	}
	for (const edit of snapshot?.edits ?? [])
		timeline.push({
			key: `edit/${edit.id}/${edit.revision}`,
			at: edit.time,
			content: <PageEdit edit={edit} />,
		});
	for (const entry of snapshot?.entries ?? []) {
		if (entry.body === null) continue;
		timeline.push({
			key: `note/${entry.to}`,
			at: entry.timestampMs,
			content: (
				<div className="journal-entry">
					<time title={new Date(entry.timestampMs).toLocaleString()}>
						{clock.format(entry.timestampMs)}
					</time>
					<span>
						<Icon name="page" />
					</span>
					<div>
						<p dir="auto">{entry.body}</p>
						<button
							type="button"
							disabled={loading}
							onClick={(event) => {
								origin.current = event.currentTarget;
								open(entry);
							}}
						>
							<Icon name="link" />
							{range(entry)}
						</button>
						{link?.({ rig: id, to: entry.to })}
					</div>
				</div>
			),
		});
	}
	timeline.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
	return (
		<>
			{source && <Source id={id} entry={source} back={() => open(undefined)} />}
			<div className="journal" hidden={!!source}>
				<div className="journal-tools">
					<div className="journal-status" aria-live="polite">
						{outcome && (
							<div role={outcome in alerts ? "alert" : "status"}>
								{outcomes[outcome]}
							</div>
						)}
						{failed ? (
							<div role="alert">
								Journal unavailable. {snapshot && "Showing earlier entries."}
							</div>
						) : loading && runs.has(id) ? (
							"Review in progress"
						) : loading ? (
							"Reading journal…"
						) : (
							snapshot &&
							(snapshot.observed
								? `Reviewed through turn ${snapshot.observed}`
								: "No turns reviewed yet")
						)}
					</div>
					<button type="button" disabled={loading} onClick={refresh}>
						Refresh
					</button>
					<button
						type="button"
						aria-label="Journal options"
						popoverTarget={options}
					>
						•••
					</button>
					<div
						className="quiet-menu journal-options"
						popover="auto"
						id={options}
					>
						<button
							type="button"
							disabled={loading || failed || state?.held || state?.running}
							onClick={request}
						>
							{loading && runs.has(id) ? "Generating…" : "Generate entry…"}
						</button>

						<Automatic
							id={id}
							state={state}
							settings={settings}
							refresh={refresh}
						/>
					</div>
				</div>
				{/* Keep focused entries mounted across background publication. */}
				<div ref={trackFocus} className="timeline">
					{(!connected || unavailable) && (
						<p role="status">
							Conversation history unavailable.{" "}
							{events.length > 0 && "Showing earlier events."}
						</p>
					)}
					{snapshot && !timeline.length && (
						<p>
							No bookkeeping entries yet. Generate an entry to review completed
							turns. Routine updates may stay quiet.
						</p>
					)}
					{timeline.map(({ key, at, content }, i) => {
						const previous = timeline[i - 1]?.at;
						return (
							<div key={key}>
								{at !== null &&
									(previous == null ||
										day.format(previous) !== day.format(at)) && (
										<h3>{day.format(at)}</h3>
									)}
								{content}
							</div>
						);
					})}
				</div>
			</div>
		</>
	);
}
