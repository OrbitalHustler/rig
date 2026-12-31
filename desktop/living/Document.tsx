import { diffWords } from "diff";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clock, date, full } from "../date";
import { MarkdownPreview } from "../nodes/FilePreview";
import { caption, useScreenshots } from "../Screenshots";
import type { Workspace } from "../workspace";
import {
	answer,
	type Entry,
	type Event,
	type Patch,
	project,
	prompt,
	type Section,
	stale,
} from "./model";
import "./document.css";

type Props = { node: number; workspace: Workspace };
type Draft = { text: string; quotes: string[] };
const empty: Draft = { text: "", quotes: [] };

export function Living({ node, workspace }: Props) {
	const [open, set] = useState(false);
	const drafts = useRef(new Map<string, Draft>());
	return (
		<>
			<button type="button" onClick={() => set(true)}>
				Living document
			</button>
			{open &&
				createPortal(
					<Reader
						node={node}
						workspace={workspace}
						drafts={drafts.current}
						close={() => set(false)}
					/>,
					document.body,
				)}
		</>
	);
}

function Reader({
	node,
	workspace,
	drafts,
	close,
}: Props & { drafts: Map<string, Draft>; close: () => void }) {
	const modal = useRef<HTMLDialogElement>(null);
	const [entries, setEntries] = useState<Entry[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, report] = useState("");
	const [loaded, load] = useState(false);
	const [active, select] = useState("");
	const [version, view] = useState<number>();
	const [edit, editSection] = useState<Patch & { original?: Section }>();
	const [draft, set] = useState(drafts.get("") ?? empty);
	const model = useMemo(() => project(entries), [entries]);
	const main = workspace.conversations.find((c) => c.home === node && c.main);
	const thread = model.threads.get(active);
	const history = version ? model.versions[version - 1] : undefined;
	const sections = history?.sections ?? model.sections;
	const disabled = busy || !loaded || !!history;
	const log = useRef<Entry[]>([]);
	const syncing = useRef(false);
	function change(next: Draft) {
		drafts.set(active, next);
		set(next);
	}
	function choose(id: string) {
		select(id);
		set(drafts.get(id) ?? empty);
	}
	const shots = useScreenshots(
		active,
		draft.text,
		(text) => change({ ...draft, text }),
		disabled,
	);
	const sync = useCallback(
		async (append?: Event & { prompt?: string }) => {
			const after = log.current.length;
			const rows = await window.pages.living({ node, after, append });
			if (after === log.current.length && rows.length) {
				log.current = [...log.current, ...rows];
				setEntries(log.current);
			}
			return rows.length;
		},
		[node],
	);
	useEffect(() => {
		const el = modal.current;
		el?.showModal();
		let stopped = false,
			timer: number;
		async function poll() {
			try {
				while (!stopped && (await sync())) {}
				if (stopped) return;
				load(true);
				const snapshot = project(log.current);
				const rigs = new Set([...snapshot.waiting.values()].map((a) => a.rig));
				for (const rig of rigs) {
					const page = await window.pages.talk(rig, {
						kind: "page",
						before: null,
					});
					if (!page || stopped) continue;
					for (const ask of snapshot.waiting.values()) {
						if (ask.rig !== rig) continue;
						for (const turn of page.turns) {
							if (turn.id === page.running) continue;
							const reply = answer(turn, ask);
							if (!reply) continue;
							if (
								!stopped &&
								!syncing.current &&
								project(log.current).waiting.has(ask.id)
							)
								await sync(reply);
							break;
						}
					}
				}
			} catch {
				if (!stopped) report("Could not sync. Rig will check again.");
			} finally {
				if (!stopped) timer = window.setTimeout(poll, 3000);
			}
		}
		void poll();
		return () => {
			stopped = true;
			clearTimeout(timer);
			el?.close();
		};
	}, [sync]);
	async function write(event: Event & { prompt?: string }) {
		if (disabled || syncing.current) return false;
		syncing.current = true;
		setBusy(true);
		report("");
		try {
			if (entries.length !== log.current.length) throw Error();
			await sync(event);
			return true;
		} catch {
			report(
				"Could not confirm this change. Check the latest version and Main before retrying.",
			);
			return false;
		} finally {
			syncing.current = false;
			setBusy(false);
		}
	}
	async function send() {
		if (!main?.bound || !draft.text.trim() || shots.pending) return;
		const ask = {
			kind: "ask" as const,
			rig: main.key,
			thread: active || crypto.randomUUID(),
			id: crypto.randomUUID(),
			base: model.versions.length,
			...draft,
		};
		const text = prompt(ask, entries);
		if (new TextEncoder().encode(text).length > 65536) {
			report("This request exceeds Main’s 64 KiB message limit.");
			return;
		}
		if (await write({ ...ask, prompt: text })) {
			drafts.delete(active);
			choose(ask.thread);
		}
	}
	const messages = entries.filter((e) => e.event.thread === active);
	const revision = history?.entry;
	return (
		<dialog
			className="living"
			ref={modal}
			aria-label="Living document"
			onCancel={(e) => {
				e.preventDefault();
				if (!busy && !edit) close();
			}}
		>
			<header>
				<strong>Living document</strong>
				<span>{workspace.pages.find((p) => p.id === node)?.title}</span>
				<select
					aria-label="Document history"
					disabled={!!edit}
					value={version ?? ""}
					onChange={(e) => view(Number(e.target.value) || undefined)}
				>
					<option value="">Current document</option>
					{model.versions.map(({ entry }, i) => (
						<option key={entry.seq} value={i + 1}>
							Version {i + 1} · {date.format(entry.at)} {clock(entry.at / 1000)}
						</option>
					))}
				</select>
				<button type="button" disabled={busy || !!edit} onClick={close}>
					Close
				</button>
			</header>
			<div className="living-grid">
				<main>
					{revision && (
						<div className="living-bar">
							Accepted by you · {full.format(revision.at)}{" "}
							<button
								type="button"
								onClick={() => {
									choose(revision.event.thread);
									view(undefined);
								}}
							>
								From{" "}
								{model.threads.get(revision.event.thread)?.title ??
									"manual edit"}
							</button>
							<button type="button" onClick={() => view(undefined)}>
								Return to latest
							</button>
						</div>
					)}
					{!sections.length && !edit && (
						<div className="living-start">
							<h1>Start with a question</h1>
							<p>
								Tell Main what you’re working on. Review proposed sections here
								before they become part of the document.
							</p>
						</div>
					)}
					{sections.map((s, i) => (
						// biome-ignore lint/a11y/noStaticElementInteractions: Native text selection, also available through copy and paste.
						<section
							key={s.seq}
							onMouseUp={() => {
								const selection = window.getSelection();
								const text = selection?.toString().trim();
								if (!text || disabled || thread?.closed) return;
								change({
									...draft,
									quotes: [
										...draft.quotes,
										"§" +
											(i + 1) +
											" · v" +
											(version ?? model.versions.length) +
											" · " +
											text,
									],
								});
								selection?.removeAllRanges();
							}}
						>
							<div className="living-bar">
								<h2>
									{i + 1}. {s.title}
								</h2>
								<button
									type="button"
									disabled={disabled || !!edit}
									onClick={() =>
										editSection({ ...s, original: s, section: i + 1 })
									}
								>
									Edit
								</button>
							</div>
							{version && revision?.seq === s.seq && (
								<div className="living-proposal">
									{model.versions[version - 2]?.sections[i] ? (
										<Changes
											previous={model.versions[version - 2].sections[i]}
											next={s}
										/>
									) : (
										<small>Added in this version</small>
									)}
								</div>
							)}
							<MarkdownPreview node={node} text={s.body} />
						</section>
					))}
					{!history &&
						messages.map(
							({ event: e }) =>
								e.kind === "answer" &&
								e.changes.map((p, index) => {
									const id = `${e.request}/${index}`;
									if (model.resolved.has(id)) return null;
									const conflict = stale(entries, e.request, p);
									const previous = model.sections[p.section - 1];
									return (
										<section key={id} className="living-proposal">
											<small>
												{conflict
													? "Section changed. Ask Main to revise."
													: p.section
														? `Proposed edit · §${p.section}`
														: "Proposed section"}
											</small>
											{previous && <Changes previous={previous} next={p} />}
											<h2>{p.title}</h2>
											<MarkdownPreview node={node} text={p.body} />
											<button
												type="button"
												className="living-primary"
												disabled={disabled || conflict || !!edit}
												onClick={() =>
													void write({
														kind: "edit",
														thread: active,
														request: e.request,
														index,
														patch: p,
													})
												}
											>
												Accept
											</button>
											<button
												type="button"
												disabled={disabled}
												onClick={() =>
													void write({
														kind: "dismiss",
														thread: active,
														request: e.request,
														index,
													})
												}
											>
												Dismiss
											</button>
										</section>
									);
								}),
						)}
					{edit ? (
						<section>
							<input
								aria-label="Section title"
								placeholder="Section title"
								value={edit.title}
								onChange={(e) =>
									editSection({ ...edit, title: e.target.value })
								}
							/>
							<textarea
								aria-label="Section Markdown"
								rows={10}
								value={edit.body}
								onChange={(e) => editSection({ ...edit, body: e.target.value })}
							/>
							<button
								type="button"
								disabled={
									disabled ||
									!edit.title.trim() ||
									edit.original !== sections[edit.section - 1]
								}
								onClick={async () => {
									if (
										await write({
											kind: "edit",
											thread: active,
											patch: {
												title: edit.title,
												body: edit.body,
												section: edit.section,
											},
										})
									)
										editSection(undefined);
								}}
							>
								{edit.original !== sections[edit.section - 1]
									? "Section changed · reopen to edit"
									: "Save section"}
							</button>
							<button type="button" onClick={() => editSection(undefined)}>
								Cancel
							</button>
						</section>
					) : (
						!history && (
							<button
								type="button"
								disabled={disabled}
								onClick={() => editSection({ title: "", body: "", section: 0 })}
							>
								＋ Add section
							</button>
						)
					)}
				</main>
				<aside>
					<div className="living-bar">
						<b>Threads</b>
						<button
							type="button"
							disabled={busy || !!edit}
							onClick={() => choose("")}
						>
							＋ New thread
						</button>
					</div>
					<div className="living-list">
						{Array.from(model.threads, ([id, t]) => (
							<button
								type="button"
								key={id}
								disabled={busy || !!edit}
								aria-current={id === active}
								onClick={() => choose(id)}
							>
								{t.closed ? "Closed · " : ""}
								{t.title}
							</button>
						))}
					</div>
					{thread && (
						<button
							type="button"
							disabled={disabled}
							onClick={() =>
								void write({
									kind: "close",
									thread: active,
									closed: !thread.closed,
								})
							}
						>
							{thread.closed ? "Reopen" : "Close thread"}
						</button>
					)}
					<div className="living-chat">
						{messages.map(({ event: e, seq }) =>
							e.kind === "ask" || e.kind === "answer" ? (
								<div key={seq}>
									<small>{e.kind === "ask" ? "You" : "Main"}</small>
									{e.kind === "ask" &&
										e.quotes.map((q) => <blockquote key={q}>{q}</blockquote>)}
									<p>{caption(e.text)}</p>
									{e.kind === "ask" && model.waiting.has(e.id) && (
										<small>
											Queued or awaiting a structured reply. Check Main for
											progress.
										</small>
									)}
								</div>
							) : null,
						)}
					</div>
					{error && <div role="alert">{error}</div>}
					{!thread?.closed && !history && (
						<div className="living-compose">
							{draft.quotes.map((q, i) => (
								<button
									type="button"
									key={q}
									onClick={() =>
										change({
											...draft,
											quotes: draft.quotes.filter((_, j) => i !== j),
										})
									}
								>
									× {q}
								</button>
							))}
							{shots.tray}
							<textarea
								aria-label="Message Main"
								placeholder="Message Main…"
								{...shots.field}
							/>
							<div className="living-bar">
								{main?.bound ? (
									<button
										type="button"
										onClick={() => {
											close();
											workspace.openChat(main.key);
										}}
									>
										Open Main
									</button>
								) : (
									<small>Start the node’s main conversation first.</small>
								)}
								<button
									className="living-primary"
									type="button"
									disabled={
										disabled ||
										!main?.bound ||
										!draft.text.trim() ||
										shots.pending
									}
									onClick={() => void send()}
								>
									Send
								</button>
							</div>
						</div>
					)}
				</aside>
			</div>
		</dialog>
	);
}

function Changes({ previous, next }: { previous: Section; next: Section }) {
	const source = `${previous.title}\n${previous.body}`;
	const target = `${next.title}\n${next.body}`;
	const parts = useMemo(
		() => diffWords(source, target, { timeout: 100 }),
		[source, target],
	);
	if (!parts) return <pre>{source}</pre>;
	const tokens = [];
	for (const [key, part] of parts.entries()) {
		tokens.push(
			part.added ? (
				<ins key={key}>{part.value}</ins>
			) : part.removed ? (
				<del key={key}>{part.value}</del>
			) : (
				part.value
			),
		);
	}
	return <pre>{tokens}</pre>;
}
