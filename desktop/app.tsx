/// <reference lib="es2024.collection" />

import {
	defaultKeymap,
	history,
	historyKeymap,
	isolateHistory,
} from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AppAction, appError, useCatalog } from "./apps/Manager";
import { useApplication } from "./apps/Work";
import { key as targetKey } from "./beside/related";
import { Conversations } from "./conversations";
import type { Target } from "./dashboard/contract";
import { Inbox } from "./dashboard/Inbox";
import { CompanionChat, Companions, Neighbors } from "./frame/Companions";
import { NodeList } from "./frame/NodeList";
import { PinButtons } from "./frame/Pins";
import { Side } from "./frame/Side";
import { useEditor, Windows } from "./frame/windows";
import { Icon } from "./icon";
import { Incidents } from "./incidents";
import { JournalRecovery } from "./journal-auto";
import { Living } from "./living/Document";
import { Actions, Marks } from "./marks";
import type { ShowMenu } from "./node-tree";
import { revealPage } from "./node-tree";
import { Documents } from "./nodes/Documents";
import { Git } from "./nodes/Git";
import { type Linked, linked } from "./nodes/linked";
import { NodePage } from "./nodes/NodePage";
import { Previews } from "./Previews";
import { PageHistory } from "./page-history";
import { TabBar } from "./tab-bar";
import { indexTree, nameOf } from "./tree";
import { type Page, Workspace } from "./workspace";
import "./style.css";
import "./frame/frame.css";
import "./frame/tools.css";
import "./frame/desktop.css";
import "./frame/panes.css";
import { writing as replies } from "./writing/session";

type EditorSessions = Map<
	number,
	{
		state: EditorView["state"];
		reset?: number;
		scrollTo: ReturnType<EditorView["scrollSnapshot"]>;
	}
>;

function Machine() {
	const [state, setState] = useState(() => window.pages.machines?.());
	useLayoutEffect(() => window.pages.onMachines?.(setState), []);
	if (!state || state.choices.length < 2) return null;
	return (
		<select
			className="machine"
			aria-label="Rig machine"
			value={state.active}
			onChange={(e) => window.pages.machine(e.currentTarget.value)}
		>
			{state.choices.map((name) => (
				<option key={name}>{name}</option>
			))}
		</select>
	);
}

const markdownStyle = syntaxHighlighting(
	HighlightStyle.define([
		...[
			tags.heading1,
			tags.heading2,
			tags.heading3,
			tags.heading4,
			tags.heading5,
			tags.heading6,
		].map((tag, level) => ({
			tag,
			fontFamily: '"Source Serif", Georgia, serif',
			fontSize: level === 0 ? "25px" : level === 1 ? "22px" : "19px",
			fontWeight: "600",
		})),
		{ tag: tags.processingInstruction, color: "#858c98" },
		{
			tag: tags.monospace,
			fontFamily: '"Adwaita Mono", "DejaVu Sans Mono", monospace',
			fontSize: "14px",
		},
	]),
);

const access = new Compartment();
function initialDocument({ id, body }: Page) {
	return {
		doc: body,
		extensions: [
			access.of([]),
			history(),
			markdownLanguage,
			markdownStyle,
			keymap.of([...defaultKeymap, ...historyKeymap]),
			EditorView.lineWrapping,
			// Sync the browser selection before the first keystroke on focus.
			EditorView.domEventObservers({ focus: (_event, view) => view.focus() }),
			EditorView.contentAttributes.of({ "aria-label": "Markdown" }),
			placeholder("Start writing…"),
			EditorView.updateListener.of((update) => {
				if (update.docChanged)
					workspace.edit(id, {
						body: update.state.doc.toString(),
					});
			}),
		],
	};
}

import { MainChat, NodeSummary } from "./nodes/Home";
import { Titles } from "./nodes/Titles";

function Editor({
	page,
	sessions,
	flank,
	node,
	extra,
}: {
	page: Page;
	sessions: EditorSessions;
	flank?: "held" | "right";
	node?: Linked;
	extra?: React.ReactNode;
}) {
	const target: Target = {
		kind: "node",
		id: String(page.id),
		name: nameOf(page),
	};
	return (
		<div className="node-work" data-flank={flank}>
			{(flank || workspace.active) && (
				<NodeBody page={page} sessions={sessions} flank={flank} />
			)}
			{flank ? (
				<Neighbors
					workspace={workspace}
					from={target}
					held={flank === "held"}
				/>
			) : (
				<div className="node-related">
					{extra}
					<Conversations workspace={workspace} node={node} />
				</div>
			)}
		</div>
	);
}
function NodeBody({
	page,
	sessions,
	flank,
}: {
	page: Page;
	sessions: EditorSessions;
	flank?: "held" | "right";
}) {
	const target: Target = {
		kind: "node",
		id: String(page.id),
		name: nameOf(page),
	};
	const [copy, report] = useState("");
	const takeover = useEditor(`node/${page.id}`);
	const catalog = useCatalog(!flank);
	const initial = useRef(page);
	const reset = workspace.resets.get(page.id);
	const applied = useRef(reset);
	const startEditing = useRef<(() => void) | null>(null);
	const host = useRef<HTMLDivElement>(null);
	const title = useRef<HTMLInputElement>(null);
	const titleSelection = useRef<
		[number, number, "forward" | "backward" | "none"] | null
	>(null);
	const view = useRef<EditorView | null>(null);
	const application = useApplication(
		flank ? undefined : page.id,
		catalog,
		workspace,
	);
	const issue = appError(catalog, page.id);
	function focusNote() {
		// Chromium can clear the hidden selection without notifying CodeMirror.
		// Refresh its DOM cache before restoring the retained range on focus.
		document.dispatchEvent(new Event("selectionchange"));
		view.current?.focus();
	}
	useLayoutEffect(() => {
		if (!host.current) return;
		const page = initial.current;
		// An external save may have replaced the note since this view closed.
		const cached = sessions.get(page.id);
		const session =
			cached?.reset === applied.current &&
			cached?.state.doc.toString() === page.body
				? cached
				: undefined;
		const { positions } = workspace.navigation;
		const restore = positions.get(page.id);
		// Text and undo history belong to the node. A space can have its
		// own cursor and scroll position on the same text.
		const state = session?.state ?? EditorState.create(initialDocument(page));
		const limit = state.doc.length;
		const line = Math.min(restore?.line ?? 0, limit);
		const editor = new EditorView({
			parent: host.current,
			state: restore
				? state.update({
						selection: {
							anchor: Math.min(restore.anchor, limit),
							head: Math.min(restore.head, limit),
						},
					}).state
				: state,
			scrollTo: restore
				? EditorView.scrollIntoView(line, { y: "start", yMargin: 0 })
				: session?.scrollTo,
		});
		// Measure a restored view before another switch can snapshot it at zero.
		if (sessions.delete(page.id)) editor.lineBlockAtHeight(0);
		if (restore) {
			editor.lineBlockAtHeight(0);
			editor.scrollDOM.scrollTop =
				editor.lineBlockAt(line).top + restore.offset;
		}
		function capture() {
			const { anchor, head } = editor.state.selection.main;
			const top = editor.scrollDOM.scrollTop;
			const line = editor.lineBlockAtHeight(top);
			positions.set(page.id, {
				body: workspace.pages.find((p) => p.id === page.id)?.body ?? page.body,
				anchor,
				head,
				line: line.from,
				offset: top - line.top,
			});
		}
		captures.add(capture);
		view.current = editor;
		if (!flank && !page.title && !workspace.navigation.initial?.focus)
			title.current?.focus();
		return () => {
			capture();
			captures.delete(capture);
			sessions.set(page.id, {
				reset: applied.current,
				state: editor.state.update({ annotations: isolateHistory.of("full") })
					.state,
				scrollTo: editor.scrollSnapshot(),
			});
			editor.destroy();
		};
	}, [sessions, flank]);

	// A remote revision starts fresh history without unmounting the
	// conversation panel or sending the replacement through the edit listener.
	useLayoutEffect(() => {
		const editor = view.current;
		if (
			!editor ||
			(reset === applied.current && editor.state.doc.toString() === page.body)
		)
			return;
		applied.current = reset;
		if (title.current === document.activeElement && titleSelection.current)
			title.current?.setSelectionRange(...titleSelection.current);
		const { anchor, head } = editor.state.selection.main;
		const top = editor.scrollDOM.scrollTop;
		const doc = editor.state.toText(page.body);
		editor.setState(
			EditorState.create({
				...initialDocument(page),
				doc,
				selection: {
					anchor: Math.min(anchor, doc.length),
					head: Math.min(head, doc.length),
				},
			}),
		);
		editor.lineBlockAtHeight(0);
		editor.scrollDOM.scrollTop = top;
	}, [reset, page]);

	const passive = !!takeover;
	useLayoutEffect(() => {
		const editor = view.current;
		if (!editor || editor.state.readOnly === passive) return;
		editor.dispatch({
			effects: access.reconfigure(
				passive
					? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
					: [],
			),
		});
	});

	const tree = indexTree(workspace.pages, workspace.collapsed);
	return (
		<>
			<div className="node-path">
				<button
					type="button"
					aria-label="Show all nodes"
					onClick={() => workspace.showDashboard(true)}
				>
					Nodes
				</button>
				{[...tree.ancestors(page.id)].reverse().map((id) => {
					const parent = tree.byId.get(id);
					return (
						parent && (
							<button
								type="button"
								key={id}
								onClick={() => workspace.select(id)}
							>
								{nameOf(parent)}
							</button>
						)
					);
				})}
				<span>{nameOf(page)}</span>
				{takeover}
				<button
					type="button"
					className="copy-number"
					aria-label={`Copy node number ${page.id}`}
					title="Copy node number"
					onClick={async () => {
						try {
							await window.pages.copyNodeNumber(page.id);
							report("Copied");
						} catch {
							report("Copy failed");
						}
					}}
					onBlur={() => report("")}
				>
					{copy || `#${page.id}`}
				</button>
			</div>
			<div className="side-middle" inert={workspace.frozen(page.id)}>
				<NodePage
					node={{ kind: "node", id: String(page.id), name: nameOf(page) }}
					heading={
						<div className="page-heading">
							<input
								aria-label="Node title"
								readOnly={passive}
								placeholder="Untitled"
								ref={title}
								onSelect={(e) => {
									const { selectionStart, selectionEnd, selectionDirection } =
										e.currentTarget;
									titleSelection.current = [
										selectionStart ?? 0,
										selectionEnd ?? 0,
										selectionDirection ?? "none",
									];
								}}
								value={page.title}
								onChange={(event) =>
									workspace.edit(page.id, { title: event.target.value })
								}
								onKeyDown={(event) => {
									if (event.key === "Enter" && !event.nativeEvent.isComposing) {
										event.preventDefault();
										startEditing.current?.();
									}
								}}
							/>
							<Titles
								key={page.id}
								workspace={workspace}
								page={page}
								disabled={passive}
							/>
							{!flank && !passive && (
								<Living key={page.id} node={page.id} workspace={workspace} />
							)}
							<Marks target={target} />
							{catalog !== undefined && (
								<AppAction node={page.id} catalog={catalog} />
							)}
						</div>
					}
				>
					{!flank && (
						<MainChat
							workspace={workspace}
							node={page.id}
							disabled={passive || !workspace.canManage}
						/>
					)}
					{!flank && (
						<NodeSummary
							key={page.id}
							node={page.id}
							workspace={workspace}
							disabled={passive}
						/>
					)}
					{issue && (
						<div role="alert" className="app-notice">
							{issue}
						</div>
					)}
					<Documents
						application={application}
						git={<Git workspace={workspace} node={page.id} />}
						startEditing={startEditing}
						node={page.id}
						body={page.body}
						disabled={!workspace.canManage || !!flank || passive}
						focus={focusNote}
						history={(close) => (
							<PageHistory
								openJournal={(rig, mode) =>
									workspace.openChat(rig, mode, { journal: true })
								}
								workspace={workspace}
								page={page}
								close={close}
							/>
						)}
					>
						<div className="editor" ref={host} />
					</Documents>
				</NodePage>
			</div>
		</>
	);
}

const progress = {
	move: "Moving…",
	delete: "Deleting…",
	restore: "Restoring…",
	create: "Creating…",
};
const saveErrors = {
	notDispatched: "Last save not sent",
	rejected: "Last save rejected",
	unknown: "Last save unconfirmed",
};
const errors = {
	checkpoint: "update the local draft copy",
	refresh: "refresh pages",
	startDraft: "save the first message on a node",
	reply: "save Codex reply",
	open: "open pages",
	layout: "confirm layout save",
	create: "confirm node creation",
	move: "confirm move",
	delete: "confirm deletion",
	restore: "confirm restore",
};
function FailedReplies() {
	const ref = useRef<HTMLDialogElement>(null);
	return (
		<>
			<button type="button" onClick={() => ref.current?.showModal()}>
				Review replies
			</button>
			<dialog
				ref={ref}
				className="confirm-delete draft-review"
				aria-label="Failed replies"
			>
				<h1>Failed replies</h1>
				<p>Copy the text here. Retry saves a local copy without sending.</p>
				{replies.failures.map(({ id, text }) => (
					<label key={id}>
						Reply for Codex #{workspace.conversationNumbers.get(id) ?? id}
						<textarea
							readOnly
							rows={5}
							value={text}
							onFocus={(e) => e.target.select()}
						/>
					</label>
				))}
				<div className="choices">
					<button type="button" onClick={() => ref.current?.close()}>
						Close
					</button>
				</div>
			</dialog>
		</>
	);
}

function Conflicts() {
	const { drafts, busy } = workspace;
	const [selected, setSelected] = useState<number>();
	const ref = useRef<HTMLDialogElement>(null);
	const ids = [...drafts.conflicts.keys()];
	const draft = selected === undefined ? undefined : drafts.get(selected);
	const remote = draft && drafts.conflicts.get(draft.id);
	const review = () =>
		setSelected(ids.find((id) => id === workspace.active?.id) ?? ids[0]);
	useLayoutEffect(() => {
		function key(e: KeyboardEvent) {
			if (
				e.ctrlKey &&
				e.shiftKey &&
				e.key.toLowerCase() === "d" &&
				!e.isComposing &&
				!document.querySelector("dialog[open]")
			) {
				e.preventDefault();
				review();
			}
		}
		window.addEventListener("keydown", key, true);
		return () => window.removeEventListener("keydown", key, true);
	});
	useLayoutEffect(() => {
		const dialog = ref.current;
		if (!dialog || selected === undefined) return;
		dialog.showModal();
		return () => dialog.close();
	}, [selected]);
	function resolve(keep: boolean) {
		if (!draft) return;
		setSelected(undefined);
		workspace.resolve(draft.id, keep);
	}
	return (
		<>
			<div role="alert" className="conflicts">
				{ids.length === 1
					? "1 draft needs review"
					: `${ids.length} drafts need review`}
				<button
					type="button"
					aria-keyshortcuts="Control+Shift+D"
					onClick={review}
				>
					Review drafts <kbd>Ctrl Shift D</kbd>
				</button>
			</div>
			{draft && (
				<dialog
					ref={ref}
					className="confirm-delete draft-review"
					aria-labelledby="review-title"
					onCancel={() => setSelected(undefined)}
				>
					<h1 id="review-title">Review local draft</h1>
					{ids.length > 1 && (
						<select
							aria-label="Local draft"
							value={draft.id}
							onChange={(e) => setSelected(Number(e.target.value))}
						>
							{ids.map((id) => (
								<option key={id} value={id}>
									#{id} · {drafts.get(id)?.title || "Untitled"}
								</option>
							))}
						</select>
					)}
					<p>
						Page #{draft.id} was {remote ? "edited" : "deleted"} elsewhere.
						Autosave is paused.
						{drafts.copy(draft.id)?.changed &&
							" The previous copy changed or was deleted. Keep again to create a separate node."}
					</p>
					<label>
						Local title
						<input
							readOnly
							value={draft.title}
							onFocus={(e) => e.target.select()}
						/>
					</label>
					<label>
						Local Markdown
						<textarea
							readOnly
							rows={7}
							onCopy={(e) => {
								const { selectionStart, selectionEnd, value } = e.currentTarget;
								// Textareas normalize line endings. Copy the exact draft when selected in full.
								if (selectionStart === 0 && selectionEnd === value.length) {
									e.preventDefault();
									e.clipboardData.setData("text/plain", draft.body);
								}
							}}
							value={draft.body}
							onFocus={(e) => e.target.select()}
						/>
					</label>
					<div className="choices">
						<button type="button" onClick={() => setSelected(undefined)}>
							Cancel
						</button>
						<button
							type="button"
							disabled={busy}
							className="delete"
							onClick={() => resolve(false)}
						>
							Discard and reload
						</button>
						<button
							type="button"
							disabled={busy}
							className="keep"
							onClick={() => resolve(true)}
						>
							Keep as new node
						</button>
					</div>
				</dialog>
			)}
		</>
	);
}

const captures = new Set<() => void>();
function App() {
	useLayoutEffect(() => {
		if (!workspace.loaded || !workspace.navigation.initial) return;
		const { tree, focus: saved } = workspace.navigation.initial;
		workspace.navigation.initial = undefined;
		const nav = document.querySelector("nav");
		if (nav && tree !== undefined) nav.scrollTop = tree;
		if (!saved) return;
		const [pane, focus] = saved.includes("/")
			? saved.split("/")
			: [".document", saved];
		const area = document.querySelector(pane) ?? document;
		const target =
			focus === "journal"
				? area.querySelector<HTMLElement>(".journal-toggle")
				: focus.startsWith("page-")
					? document.getElementById(focus)
					: focus === "reply"
						? area.querySelector<HTMLElement>(
								".chat .composer textarea[aria-label='Message']",
							)
						: focus === "title"
							? area.querySelector<HTMLElement>('[aria-label="Node title"]')
							: null;
		// A full-width chat can cover the editor.
		const preferred = target ?? area.querySelector<HTMLElement>(".cm-content");
		const visible = preferred?.checkVisibility({ visibilityProperty: true })
			? preferred
			: area.querySelector<HTMLElement>(".journal-toggle");
		(visible ?? document.getElementById("new-page"))?.focus({
			preventScroll: true,
		});
	});

	const menu = useRef<ShowMenu>(null);
	const [search, setSearch] = useState(false);
	const [sessions] = useState<EditorSessions>(() => new Map());
	useLayoutEffect(() => {
		const id = workspace.focusRow;
		if (id === undefined || workspace.busy) return;
		workspace.focusRow = undefined;
		const target = document.getElementById(
			id === null ? "new-page" : `page-${id}`,
		);
		target?.focus({ preventScroll: true });
		// A reordered button may already have focus, even outside the viewport.
		revealPage(target);
	});

	const { active, loaded, failure, busy } = workspace;
	const documentPage = active ?? workspace.navigation.behindChat;
	const node = documentPage && linked(workspace, documentPage.id);
	const { navigation, owner } = workspace;
	const space = workspace.current.choice;
	const held = space.held && workspace.resolveTarget(space.held);
	const panel = active ? node?.selected : navigation.panels.get(null)?.key;
	const side = owner && navigation.sides.get(targetKey(owner));
	const heldVisible =
		held &&
		(!owner || targetKey(owner) !== targetKey(held)) &&
		side?.open !== targetKey(held) &&
		!(
			held.kind === "conversation" &&
			(active || navigation.selected === "all") &&
			panel === workspace.rowFor(held)?.key
		) &&
		!(held.kind === "node" && String(active?.id) === held.id);
	function flank(t: Target, place: "held" | "right") {
		const key = space.id + targetKey(t);
		if (t.kind === "node") {
			const page = workspace.pages.find((p) => String(p.id) === t.id);
			return (
				page && (
					<Editor key={key} sessions={sessions} page={page} flank={place} />
				)
			);
		}
		const row = workspace.rowFor(t);
		return (
			row && (
				<CompanionChat
					key={key}
					held={place === "held"}
					workspace={workspace}
					row={row}
				/>
			)
		);
	}
	const companions = owner && (
		<Companions
			key={space.id + targetKey(owner)}
			owner={owner}
			node={active ? node : undefined}
			workspace={workspace}
			render={(t) => flank(t, "right")}
		/>
	);
	const offline = loaded && workspace.drafts.offline;
	const journalFailure = workspace.journals.failure;
	const { failed, conflicts } = workspace.drafts;
	const { notice } = workspace;
	const reason = active && failed.get(active.id);
	const saveMessage = reason
		? saveErrors[reason]
		: failed.size === 1
			? "1 save needs attention"
			: `${failed.size} saves need attention`;
	return (
		<Actions.Provider
			value={(target) =>
				workspace.resolveTarget(target) ? (
					<PinButtons
						target={target}
						space={space}
						change={(v) => workspace.mark(v)}
					/>
				) : null
			}
		>
			<div
				className="frame desktop"
				style={
					workspace.navigation.rail.width
						? {
								gridTemplateColumns: `min(${workspace.navigation.rail.width}px, 40vw) minmax(0,1fr)`,
							}
						: undefined
				}
				data-pages-loaded={loaded}
			>
				<div className="frame-brand">
					<Windows workspace={workspace} />
					<Machine />
					<span className="machine-space" title={workspace.current.choice.name}>
						{workspace.current.choice.name}
					</span>
				</div>
				<TabBar
					key={workspace.current.choice.id}
					workspace={workspace}
					search={search}
					setSearch={setSearch}
				/>
				<Side
					menu={menu}
					workspace={workspace}
					selectedChat={active ? panel : navigation.middle}
					find={() => setSearch(true)}
				>
					{workspace.undo !== null && (
						<button
							type="button"
							className="undo"
							disabled={!workspace.canManage}
							onClick={() => workspace.restore()}
						>
							Undo deletion <kbd>Ctrl Z</kbd>
						</button>
					)}
					<Incidents loaded={loaded} openFailed={failure === "open"} />
				</Side>
				<main>
					<div className="stage" inert={workspace.closing}>
						{heldVisible && <div className="held">{flank(held, "held")}</div>}
						<div className="frame-panes">
							<section className="document">
								<Previews workspace={workspace} />
								{loaded && (
									<Inbox
										key={workspace.current.choice.id}
										workspace={workspace}
										see={workspace.see}
									/>
								)}
								<div
									className="nodes-host"
									hidden={!workspace.navigation.nodes}
								>
									{loaded && (
										<NodeList
											key={workspace.current.choice.id}
											visible={workspace.navigation.nodes}
											workspace={workspace}
											menu={menu}
										/>
									)}
								</div>
								{navigation.preview ||
								workspace.navigation.dashboard ||
								workspace.navigation.nodes ? null : documentPage ? (
									<Editor
										key={`${workspace.current.choice.id}/${documentPage.id}`}
										page={documentPage}
										sessions={sessions}
										node={node}
										extra={active && companions}
									/>
								) : workspace.navigation.all ? (
									<Conversations
										key={workspace.current.choice.id}
										workspace={workspace}
									/>
								) : (
									<div className="empty">
										{loaded ? (
											<>
												<Icon name="page" />
												<h1>
													{workspace.pages.length
														? "No open tabs"
														: workspace.undo !== null
															? "No nodes"
															: "Create your first node"}
												</h1>
												<button
													type="button"
													disabled={!workspace.canManage}
													onClick={() => workspace.create(null)}
												>
													<Icon name="plus" />
													New node
												</button>
											</>
										) : (
											!failure && "Opening nodes…"
										)}
									</div>
								)}
							</section>
							{navigation.middle && companions}
						</div>
					</div>
					{conflicts.size > 0 && <Conflicts />}
					{journalFailure && !busy && (
						<JournalRecovery
							key={journalFailure.id}
							{...journalFailure}
							number={workspace.conversationNumbers.get(journalFailure.id)}
							settings={workspace.journals}
						/>
					)}
					<footer>
						{offline && (
							<output>
								{workspace.dirty
									? "Not saved yet · reconnecting"
									: "Reconnecting…"}
							</output>
						)}
						{failure && failure !== "conflict" ? (
							<div
								role="alert"
								className={
									failure === "refresh" || replies.failed
										? "tree-notice"
										: undefined
								}
							>
								{failure === "save"
									? saveMessage
									: failure === "refresh" && notice
										? `Couldn’t ${errors[notice.kind]} or refresh pages`
										: `Couldn’t ${errors[failure]}`}
								{replies.failed && <FailedReplies />}
								{failure === "save" && (
									<div className="failed-pages">
										{workspace.pages.map((page) => {
											const outcome = failed.get(page.id);
											if (!outcome) return null;
											const label = `${nameOf(page)} · #${page.id} · ${saveErrors[outcome]}`;
											return (
												<button
													type="button"
													key={page.id}
													className="failed-page"
													aria-label={`Show ${label}`}
													title={label}
													onClick={() => workspace.select(page.id)}
												>
													{nameOf(page)}
												</button>
											);
										})}
									</div>
								)}
								<button
									type="button"
									disabled={busy}
									onClick={() => workspace.retry()}
								>
									Retry
								</button>
							</div>
						) : offline ? null : notice ? (
							<div role="alert" className="tree-notice">
								{notice.stale
									? notice.kind === "delete"
										? "Branch changed. Nothing deleted."
										: "Pages changed. Action canceled."
									: `Couldn’t ${errors[notice.kind]}`}
								{notice.retry &&
									notice.retry.treeVersion === workspace.treeVersion &&
									workspace.canManage && (
										<button
											type="button"
											onClick={() => workspace.retryCommand()}
										>
											Retry
										</button>
									)}
								<button type="button" onClick={() => workspace.dismissNotice()}>
									Dismiss
								</button>
							</div>
						) : journalFailure ? (
							<output>Check journal setting</output>
						) : workspace.working ? (
							<output>Checking conversation…</output>
						) : workspace.operation ? (
							<output>{progress[workspace.operation]}</output>
						) : (
							active && (
								<output>
									{conflicts.has(active.id) ? (
										"Autosave paused"
									) : workspace.drafts.waiting ||
										replies.dirty ||
										workspace.journals.saving ? (
										"Saving…"
									) : (
										<>
											<Icon name="saved" />
											Saved
										</>
									)}
								</output>
							)
						)}
						{active && <span>Markdown</span>}
					</footer>
				</main>
			</div>
		</Actions.Provider>
	);
}

const element = document.getElementById("root");
if (!element) throw new Error("Missing root");
const root = createRoot(element);
const render = () => root.render(<App />);
const paint = (mode?: "commit") =>
	mode === "commit" ? flushSync(render) : render();
const other: Workspace | undefined = window.opener?.rigWorkspace?.second;
const workspace = other ?? new Workspace(paint);
window.rigWorkspace = workspace;
if (other) {
	window.detachRig = () => root.unmount();
	other.attach(paint, window.pages);
}

workspace.capture = () => {
	for (const capture of captures) capture();
	const active = document.activeElement;
	const tree = document.querySelector("nav")?.scrollTop ?? 0;
	const focus = active?.closest(".journal-toggle,.journal-pane")
		? "journal"
		: active?.matches(".page")
			? active.id
			: active?.matches(".composer textarea[aria-label='Message']")
				? "reply"
				: active?.matches('[aria-label="Node title"]')
					? "title"
					: "markdown";
	const pane = active?.closest(".held")
		? ".held"
		: active?.closest(".companions")
			? ".companions"
			: undefined;
	return { tree, focus: pane ? `${pane}/${focus}` : focus };
};
