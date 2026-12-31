import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { SeeEvent } from "./dashboard/contract";
import { watch } from "./dashboard/see";
import { Icon } from "./icon";
import { Automatic } from "./journal-auto";
import type { JournalMessage, Position } from "./journal-messages";
import type { JournalSettings, Setting } from "./journal-settings";
import {
	type Action,
	journalRows,
	Timeline,
	type View,
} from "./journal-timeline";
import type { Entry } from "./page-history";
import { revealOnResize } from "./reveal";
import { type Turn, Turns } from "./turns";
import type { Conversation, Workspace } from "./workspace";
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
	stretches?: Conversation["stretches"];
	actions?: Action[];
	stories?: {
		title: string;
		body: string;
		turn: string;
		item: string;
		at: number;
	}[];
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

const trackFocus = revealOnResize(":focus");

export const LinkAction = createContext<
	((key: { rig: string; to: number }) => React.ReactNode) | null
>(null);
export function Journal({
	primary,
	workspace,
	number,
	connected,
	jump,
	id,
	settings,
	messages,
	current,
	onClose,
	onMessages,
}: {
	messages?: JournalMessage[];
	current?: Position;
	onClose?: () => void;
	onMessages?: (open: boolean) => void;
	primary: boolean;
	workspace: Workspace;

	id: string;
	settings: JournalSettings;
	number: number | null;
	connected: boolean;
	jump: (turn: string, item?: string) => void;
}) {
	const [view, setView] = useState<View>(
		primary && workspace.departure?.key === id ? "Actions" : "Story",
	);
	const [search, setSearch] = useState("");
	const query = search.trim().toLowerCase();
	const [replies, setReplies] = useState(true);
	const [expanded, setExpanded] = useState(new Set<string>());
	const notify = useEffectEvent((open: boolean) => onMessages?.(open));
	useEffect(() => {
		if (view !== "Messages") return;
		notify(true);
		return () => notify(false);
	}, [view]);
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
	const feed = useRef<HTMLDivElement | null>(null);
	const focusFeed = useCallback((el: HTMLDivElement | null) => {
		feed.current = el;
		return trackFocus(el);
	}, []);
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
	const rows = journalRows({
		workspace,
		snapshot,
		events,
		jump,
		view,
		query,
		messages,
		current,
		replies,
		expanded,
		agent:
			workspace.conversations.find((c) => c.key === id)?.provider === "claude"
				? "Claude"
				: "Codex",
		toggle: (key) =>
			setExpanded((previous) => {
				const next = new Set(previous);
				if (!next.delete(key)) next.add(key);
				return next;
			}),
		controls: (entry) => (
			<>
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
			</>
		),
	});
	const selected = rows.find((row) => row.selected)?.key;
	function filter(value: string) {
		setSearch(value);
		if (feed.current) feed.current.scrollTop = 0;
	}
	useLayoutEffect(() => {
		if (selected && !query)
			feed.current
				?.querySelector('[aria-current="true"]')
				?.scrollIntoView({ block: "nearest" });
	}, [selected, query]);
	useLayoutEffect(() => {
		const target = workspace.departure;
		if (!primary || target?.key !== id || !snapshot) return;
		if (view !== "Actions" || search) {
			setView("Actions");
			setSearch("");
			return;
		}
		const line = feed.current?.querySelector<HTMLElement>(
			`[data-departure="${target.visit}"]`,
		);
		if (line) {
			workspace.departure = undefined;
			line.focus();
			line.scrollIntoView({ block: "center" });
		}
	}, [workspace, snapshot, primary, id, view, search]);
	return (
		<>
			{source && <Source id={id} entry={source} back={() => open(undefined)} />}
			<div className="journal" hidden={!!source}>
				<div className="journal-title">
					Journal{" "}
					<small>{rows.reduce((n, row) => n + (row.count ?? 1), 0)}</small>
					{onClose && (
						<button type="button" aria-label="Close journal" onClick={onClose}>
							<Icon name="close" />
						</button>
					)}
				</div>
				<fieldset className="journal-views" aria-label="Journal views">
					{(["Story", "Actions", "Messages"] as const).map((name) => (
						<button
							type="button"
							key={name}
							aria-pressed={view === name}
							onClick={() => {
								if (name !== view || search) {
									setView(name);
									filter("");
								}
							}}
						>
							{name}
						</button>
					))}
				</fieldset>
				<label className="journal-search">
					<Icon name="search" />
					<input
						type="search"
						placeholder="Find an entry…"
						aria-label="Find a journal entry"
						value={search}
						onChange={(e) => filter(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Escape" && search) {
								e.preventDefault();
								e.stopPropagation();
								filter("");
							}
							if (e.key === "Enter" && !e.nativeEvent.isComposing) {
								e.preventDefault();
								feed.current
									?.querySelector<HTMLElement>("button:enabled,summary")
									?.click();
							}
						}}
					/>
				</label>
				<div className="journal-guide">
					{view === "Story"
						? "Highlights by the bookkeeper"
						: view === "Actions"
							? "Workers, changes and runs"
							: "Your messages"}
					{view === "Messages" && (
						<label>
							<input
								type="checkbox"
								checked={replies}
								onChange={(e) => setReplies(e.target.checked)}
							/>{" "}
							Show replies
						</label>
					)}
				</div>
				{/* Keep focused entries mounted across background publication. */}
				<div ref={focusFeed} className="timeline" data-view={view}>
					{view === "Actions" && (!connected || unavailable) && (
						<p role="status">
							Conversation history unavailable.{" "}
							{events.length > 0 && "Showing earlier events."}
						</p>
					)}
					<Timeline rows={rows} />
					{!rows.length && (snapshot || view === "Messages") && (
						<p role="status">
							{query
								? "No matching entries"
								: view === "Story"
									? "No bookkeeping entries yet. Generate an entry to review completed turns. Routine updates may stay quiet."
									: view === "Actions"
										? "No actions yet."
										: messages
											? "No messages yet."
											: "Reading messages…"}
						</p>
					)}
				</div>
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
			</div>
		</>
	);
}
