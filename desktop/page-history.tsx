import { diffLines } from "diff";
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Stamp } from "./date";
import type { JournalEntry } from "./journal";
import { Reference } from "./reference";
import { Summary } from "./summary";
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
export interface HistoryRequests {
	(command: { History: { id: number; before?: number } }): Promise<List>;
	(command: { Version: { id: number; revision: number } }): Promise<Page>;
	(command: {
		Revert: { id: number; revision: number; to: number };
	}): Promise<Page | { status: "stale" }>;
}

function Modal({
	title,
	close,
	busy,
	children,
}: {
	title: string;
	close: () => void;
	busy?: boolean;
	children: ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const modal = ref.current;
		if (!modal) return;
		modal.showModal();
		return () => modal.close();
	}, []);
	return (
		<dialog
			className="page-history"
			ref={ref}
			aria-label={title}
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
				<Modal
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
				</Modal>
			)}
		</>
	);
}

export function PageHistory({
	workspace,
	page,
}: {
	workspace: Workspace;
	page: Page;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				disabled={!workspace.canManage}
				onClick={() => setOpen(true)}
			>
				History
			</button>
			{open && (
				<History
					workspace={workspace}
					page={page}
					close={() => setOpen(false)}
				/>
			)}
		</>
	);
}

function History({
	workspace,
	page,
	close,
}: {
	workspace: Workspace;
	page: Page;
	close: () => void;
}) {
	const { id } = page;
	const [list, setList] = useState<List>();
	const [selected, select] = useState<number>();
	const [preview, setPreview] = useState<Page>();
	const [error, fail] = useState("");
	const [busy, setBusy] = useState(false);
	const current = list?.entries[0]?.revision;
	useEffect(() => {
		let active = true;
		async function start() {
			if (!(await workspace.drafts.flush()) || !workspace.canManage)
				throw Error();
			const result = await window.pages.pageHistory({ History: { id } });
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
	}, [workspace, id]);
	useEffect(() => {
		if (selected === undefined) return;
		let active = true;
		version(id, selected)
			.then((result) => {
				if (active) setPreview(result);
			})
			.catch(() => {
				if (active) fail("Version unavailable. Reopen History.");
			});
		return () => {
			active = false;
		};
	}, [id, selected]);
	const stale =
		current !== undefined &&
		(current !== page.revision || workspace.drafts.offline);
	async function more() {
		if (!list) return;
		setBusy(true);
		try {
			const next = await window.pages.pageHistory({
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
		if (!preview || current === undefined || preview.revision !== selected)
			return;
		setBusy(true);
		if (await workspace.bringBack(id, current, selected)) close();
		else
			fail("Could not confirm the change. Check the page and reopen History.");
		setBusy(false);
	}
	const ready = preview && preview.revision === selected && !error && !stale;
	return (
		<Modal title={`Page history · #${id}`} close={close} busy={busy}>
			{error || stale ? (
				<p role="alert">
					{error ||
						"The page changed or went offline. Reopen History to compare again."}
				</p>
			) : !list ? (
				<p>Saving and reading history…</p>
			) : (
				<div className="history-content">
					<div className="history-list">
						{list.notes?.length && (
							<details className="history-notes">
								<Summary>Journal · {list.notes.length}</Summary>
								{list.notes.map(({ rig, name, number, entry }) => (
									<button
										type="button"
										disabled={busy}
										key={`${rig}/${entry.to}`}
										onClick={() => {
											close();
											workspace.middle(rig);
											workspace.journal(rig, true);
										}}
									>
										<small>
											<Stamp at={entry.timestampMs} /> ·{" "}
											<Reference chat={{ name, number }} />
										</small>
										{entry.body}
									</button>
								))}
							</details>
						)}
						{list.entries.map((e) => (
							<button
								type="button"
								key={e.revision}
								disabled={busy}
								aria-pressed={selected === e.revision}
								onClick={() => select(e.revision)}
							>
								<small>
									{e.revision === current ? "Current · " : ""}
									{stamp(e)}
								</small>
								{e.time !== null && (
									<span>
										{e.author} · {e.reason}
										{e.source !== null && ` · v${e.source}`}
									</span>
								)}
							</button>
						))}
						{list.more && (
							<button type="button" disabled={busy} onClick={more}>
								Earlier versions
							</button>
						)}
					</div>
					{ready ? (
						<Compare key={selected} before={page} after={preview} />
					) : (
						<p>Reading…</p>
					)}
				</div>
			)}
			{ready && (
				<div className="history-bottom">
					{current === selected ? (
						"Current version"
					) : (
						<>
							<span className="removed-key">− Current</span>
							<span className="added-key">+ Selected</span>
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
		</Modal>
	);
}
