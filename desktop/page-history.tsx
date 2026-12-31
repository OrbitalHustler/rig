import { diffLines } from "diff";
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { type OpenMode, openMode } from "./dashboard/contract";
import { Stamp } from "./date";
import type { JournalEntry } from "./journal";
import { MarkdownPreview } from "./nodes/FilePreview";
import { Reference } from "./reference";

import type { Page, Workspace } from "./workspace";
import "./page-history.css";

export type Entry = {
	id: number;
	revision: number;
	time: number | null;
	author: string;
	reason: string;
	source: number | null;
	title?: string;
	prior?: number | null;
};
type List = {
	notes?: {
		rig: string;
		number: number;
		name: string | null;
		entry: JournalEntry;
	}[];
	entries: Entry[];
	more: boolean;
};
type Note = NonNullable<List["notes"]>[number];
function timeline(list: List) {
	// Core pages revisions separately and includes all notes on the first page.
	// Sort a copy so the current revision and pagination cursor never move.
	const rows: (Entry | Note)[] = [...list.entries, ...(list.notes ?? [])];
	const when = (row: Entry | Note) =>
		"entry" in row ? row.entry.timestampMs : (row.time ?? -Infinity);
	return rows.sort((a, b) => when(b) - when(a));
}

export interface HistoryRequests {
	(command: { History: { id: number; before?: number } }): Promise<List>;
	(command: { Version: { id: number; revision: number } }): Promise<Page>;
	(command: {
		Revert: { id: number; revision: number; to: number };
	}): Promise<Page | { status: "stale" }>;
}

function HistoryDialog({
	inline = false,
	title,
	close,
	busy,
	children,
}: {
	inline?: boolean;
	title: string;
	close: () => void;
	busy?: boolean;
	children: ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const modal = ref.current;
		if (!modal) return;
		const pane = modal.parentElement;
		if (!inline || !pane) {
			modal.showModal();
			return () => modal.close();
		}
		// Stacked chat may leave too little height for both revisions and diff.
		function layout() {
			if (!modal || !pane?.clientHeight) return;
			const overlay = pane.clientHeight < 380 || pane.clientWidth < 300;
			if (modal.open && modal.matches(":modal") === overlay) return;
			modal.close();
			if (overlay) modal.showModal();
			else modal.show();
		}
		const observer = new ResizeObserver(layout);
		observer.observe(pane);
		layout();
		return () => {
			observer.disconnect();
			modal.close();
		};
	}, [inline]);
	return (
		<dialog
			className="page-history"
			ref={ref}
			aria-label={title}
			onKeyDown={(e) => {
				if (e.key === "Escape" && !e.currentTarget.matches(":modal")) {
					e.stopPropagation();
					if (!busy) close();
				}
			}}
			onCancel={(event) => {
				event.preventDefault();
				if (!busy) close();
			}}
		>
			<div className="history-top">
				<strong>{title}</strong>
				<button type="button" disabled={busy} onClick={close}>
					Close
				</button>
			</div>
			{children}
		</dialog>
	);
}
function Changes({ before, after }: { before: string; after: string }) {
	const parts = diffLines(before, after, { timeout: 100 });
	if (!parts)
		return (
			<>
				<b>Before</b>
				<pre>{before}</pre>
				<b>After</b>
				<pre>{after}</pre>
			</>
		);
	return (
		<pre>
			{parts.map((p, i) => (
				<span
					key={i.toString()}
					className={p.added ? "addition" : p.removed ? "removal" : ""}
				>
					{p.value}
					{before.endsWith("\n") !== after.endsWith("\n") &&
						(p.added || p.removed) &&
						!p.value.endsWith("\n") && <small> · No final newline</small>}
				</span>
			))}
		</pre>
	);
}
function Compare({
	before,
	after,
}: {
	before: Pick<Page, "title" | "body">;
	after: Page;
}) {
	return (
		<div className="history-diff">
			<div className="history-title">
				<Changes before={before.title} after={after.title} />
			</div>
			<Changes before={before.body} after={after.body} />
		</div>
	);
}
function HistoryTime({ at }: { at: number }) {
	return (
		<>
			<Stamp at={at} mode="day" /> · <Stamp at={at} mode="clock" />
		</>
	);
}
function stamp(entry: Entry) {
	return entry.time === null ? "Before history" : <Stamp at={entry.time} />;
}
function version(id: number, revision: number) {
	return window.pages.pageHistory({ Version: { id, revision } });
}
export function PageEdit({ edit }: { edit: Entry }) {
	const [open, setOpen] = useState(false);
	const [change, setChange] = useState<[Page | undefined, Page] | null>();
	const { id, revision, prior } = edit;
	useEffect(() => {
		if (!open) return;
		let active = true;
		Promise.all([prior ? version(id, prior) : undefined, version(id, revision)])
			.then((pair) => {
				if (active) setChange(pair);
			})
			.catch(() => {
				if (active) setChange(null);
			});
		return () => {
			active = false;
		};
	}, [id, revision, prior, open]);
	return (
		<>
			<button
				type="button"
				className="page-edit"
				onClick={() => {
					setChange(undefined);
					setOpen(true);
				}}
			>
				Edited <Reference node={{ id, title: edit.title || "Untitled" }} /> ·{" "}
				{edit.reason}
				<small>
					v{revision} · {stamp(edit)}
				</small>
			</button>
			{open && (
				<HistoryDialog
					title={`Edited #${id} · ${edit.reason}`}
					close={() => setOpen(false)}
				>
					{change ? (
						<Compare
							before={change[0] ?? { title: "", body: "" }}
							after={change[1]}
						/>
					) : change === null ? (
						"Version unavailable"
					) : (
						"Reading…"
					)}
				</HistoryDialog>
			)}
		</>
	);
}

export function PageHistory({
	workspace,
	page,
	close,
	openJournal,
	request = window.pages.pageHistory,
}: {
	workspace: Pick<Workspace, "canManage" | "bringBack"> & {
		drafts: Pick<Workspace["drafts"], "offline" | "flush">;
	};
	openJournal?: (rig: string, mode?: OpenMode) => void;
	request?: HistoryRequests;
	page: Page;
	close: () => void;
}) {
	const { id } = page;
	const [list, setList] = useState<List>();
	const [rendered, showRendered] = useState(false);
	const [choice, select] = useState<number | Note>();
	const selected = typeof choice === "number" ? choice : undefined;
	const note = typeof choice === "object" ? choice : undefined;
	const rows = useMemo(() => (list ? timeline(list) : []), [list]);
	const [preview, setPreview] = useState<Page>();
	const [error, fail] = useState("");
	const [busy, setBusy] = useState(false);
	const current = list?.entries[0]?.revision;
	const timelineRef = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (choice !== undefined)
			timelineRef.current
				?.querySelector('[aria-pressed="true"]')
				?.scrollIntoView({ block: "nearest" });
	}, [choice]);
	useEffect(() => {
		let active = true;
		async function start() {
			if (!(await workspace.drafts.flush()) || !workspace.canManage)
				throw Error();
			const result = await request({ History: { id } });
			if (!result.entries?.length) throw Error();
			if (active) {
				setList(result);
				select(result.entries[1]?.revision ?? result.entries[0].revision);
			}
		}
		start().catch(() => {
			if (active)
				fail(
					"Could not open history. Check the saved page and resolve any draft first.",
				);
		});
		return () => {
			active = false;
		};
	}, [workspace, id, request]);
	useEffect(() => {
		if (selected === undefined) return;
		let active = true;
		request({ Version: { id, revision: selected } })
			.then((result) => {
				if (active) setPreview(result);
			})
			.catch(() => {
				if (active) fail("Version unavailable. Reopen History.");
			});
		return () => {
			active = false;
		};
	}, [id, selected, request]);
	const stale =
		current !== undefined &&
		(current !== page.revision || workspace.drafts.offline);
	async function more() {
		if (!list) return;
		setBusy(true);
		try {
			const next = await request({
				History: { id, before: list.entries.at(-1)?.revision },
			});
			setList({
				...list,
				entries: list.entries.concat(next.entries),
				more: next.more,
			});
		} catch {
			fail("Could not read earlier versions. Reopen History.");
		} finally {
			setBusy(false);
		}
	}
	async function restore() {
		if (
			selected === undefined ||
			!preview ||
			current === undefined ||
			preview.revision !== selected
		)
			return;
		setBusy(true);
		if (await workspace.bringBack(id, current, selected)) close();
		else
			fail("Could not confirm the change. Check the page and reopen History.");
		setBusy(false);
	}
	const ready = preview && preview.revision === selected && !error && !stale;
	return (
		<HistoryDialog
			inline
			title="Revisions and journal"
			close={close}
			busy={busy}
		>
			{error || stale ? (
				<p role="alert">
					{error ||
						"The page changed or went offline. Reopen History to compare again."}
				</p>
			) : !list ? (
				<p>Saving and reading history…</p>
			) : (
				<div className="history-content">
					<div className="history-list" ref={timelineRef}>
						{rows.map((e) =>
							"entry" in e ? (
								<button
									type="button"
									key={`${e.rig}/${e.entry.to}`}
									className="history-journal"
									disabled={busy}
									aria-pressed={note === e}
									onClick={() => select(e)}
								>
									<small>
										Journal · <HistoryTime at={e.entry.timestampMs} />
									</small>
									<span className="journal-source">
										{e.name || `Conversation #${e.number}`}
									</span>
									<span className="journal-summary">{e.entry.body}</span>
								</button>
							) : (
								<button
									type="button"
									key={e.revision}
									disabled={busy}
									aria-pressed={selected === e.revision}
									onClick={() => select(e.revision)}
								>
									<small>
										{e.revision === current ? "Current · " : "Note · "}
										{e.time === null ? (
											"Before history"
										) : (
											<HistoryTime at={e.time} />
										)}
									</small>
									{e.time !== null && (
										<span>
											{e.author} · {e.reason}
											{e.source !== null && ` · v${e.source}`}
										</span>
									)}
								</button>
							),
						)}
						{list.more && (
							<button type="button" disabled={busy} onClick={more}>
								Earlier versions
							</button>
						)}
					</div>
					{note ? (
						<div
							key={`${note.rig}/${note.entry.to}`}
							className="journal-detail"
						>
							<Reference chat={{ name: note.name, number: note.number }} />
							<p>{note.entry.body}</p>
						</div>
					) : ready ? (
						rendered ? (
							<MarkdownPreview node={id} key={selected} text={preview.body} />
						) : (
							<Compare key={selected} before={page} after={preview} />
						)
					) : (
						<p>Reading…</p>
					)}
				</div>
			)}
			{note && !error && !stale && (
				<div className="history-bottom">
					<span>
						<HistoryTime at={note.entry.timestampMs} />
					</span>
					{openJournal && (
						<button
							type="button"
							disabled={busy}
							onClick={(event) => {
								const mode = openMode(event);
								if (mode !== "background") close();
								openJournal(note.rig, mode);
							}}
						>
							Open journal
						</button>
					)}
				</div>
			)}
			{ready && (
				<div className="history-bottom">
					<button type="button" onClick={() => showRendered(!rendered)}>
						{rendered ? "Show changes" : "Preview revision"}
					</button>
					{current === selected ? (
						"Current version"
					) : (
						<>
							{!rendered && <span className="removed-key">− Current</span>}
							{!rendered && <span className="added-key">+ Selected</span>}
							<button
								type="button"
								disabled={
									busy ||
									(page.title === preview.title && page.body === preview.body)
								}
								onClick={restore}
							>
								Bring back
							</button>
						</>
					)}
				</div>
			)}
		</HistoryDialog>
	);
}
