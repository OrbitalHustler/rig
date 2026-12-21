/// <reference lib="es2024.collection" />
import {
	defaultKeymap,
	history,
	historyKeymap,
	isolateHistory,
} from "@codemirror/commands";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Conversations } from "./conversations";
import { Icon } from "./icon";
import { Incidents } from "./incidents";
import { PageTree, revealPage } from "./page-tree";
import { TabBar } from "./tab-bar";
import { nameOf } from "./tree";
import { type Page, Workspace } from "./workspace";
import "./style.css";
import { replies } from "./replies";

type EditorSessions = Map<
	number,
	{
		state: EditorView["state"];
		scrollTo: ReturnType<EditorView["scrollSnapshot"]>;
	}
>;

function initialDocument({ id, body }: Page) {
	return {
		doc: body,
		extensions: [
			history(),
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

function Editor({ page, sessions }: { page: Page; sessions: EditorSessions }) {
	const initial = useRef(page);
	const host = useRef<HTMLDivElement>(null);
	const title = useRef<HTMLInputElement>(null);
	const view = useRef<EditorView | null>(null);
	useLayoutEffect(() => {
		if (!host.current) return;
		const page = initial.current;
		// An external save may have replaced the note since this view closed.
		const cached = sessions.get(page.id);
		if (cached && !cached.state.doc.eq(cached.state.toText(page.body)))
			sessions.delete(page.id);
		const reading = workspace.navigation.positions.get(page.id);
		const restore =
			!sessions.has(page.id) && reading?.body === page.body
				? reading
				: undefined;
		const editor = new EditorView({
			...(restore && {
				selection: { anchor: restore.anchor, head: restore.head },
				scrollTo: EditorView.scrollIntoView(restore.line, {
					y: "start",
					yMargin: 0,
				}),
			}),
			parent: host.current,
			...(sessions.get(page.id) ?? initialDocument(page)),
		});
		// Measure a restored view before another switch can snapshot it at zero.
		if (sessions.delete(page.id)) editor.lineBlockAtHeight(0);
		if (restore) {
			editor.lineBlockAtHeight(0);
			editor.scrollDOM.scrollTop =
				editor.lineBlockAt(restore.line).top + restore.offset;
		}
		function capture() {
			const { anchor, head } = editor.state.selection.main;
			const top = editor.scrollDOM.scrollTop;
			const line = editor.lineBlockAtHeight(top);
			workspace.navigation.positions.set(page.id, {
				body: editor.state.doc.toString(),
				anchor,
				head,
				line: line.from,
				offset: top - line.top,
			});
		}
		captureEditor = capture;
		view.current = editor;
		if (!page.title && !workspace.navigation.initial?.focus)
			title.current?.focus();
		return () => {
			capture();
			captureEditor = undefined;
			sessions.set(page.id, {
				state: editor.state.update({ annotations: isolateHistory.of("full") })
					.state,
				scrollTo: editor.scrollSnapshot(),
			});
			editor.destroy();
		};
	}, [sessions]);

	return (
		<>
			<input
				aria-label="Page title"
				placeholder="Untitled"
				ref={title}
				value={page.title}
				onChange={(event) =>
					workspace.edit(page.id, { title: event.target.value })
				}
				onKeyDown={(event) => {
					if (event.key === "Enter" && !event.nativeEvent.isComposing) {
						event.preventDefault();
						view.current?.focus();
					}
				}}
			/>
			<Conversations workspace={workspace} page={page.id} />
			<div className="editor" ref={host} />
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
	reply: "save Codex reply",
	open: "open pages",
	layout: "confirm layout save",
	create: "confirm page creation",
	move: "confirm move",
	delete: "confirm deletion",
	restore: "confirm restore",
};
let captureEditor: (() => void) | undefined;
function App() {
	useLayoutEffect(() => {
		if (!workspace.loaded || !workspace.navigation.initial) return;
		const { tree, focus } = workspace.navigation.initial;
		workspace.navigation.initial = undefined;
		const nav = document.querySelector("nav");
		if (nav) nav.scrollTop = tree;
		if (!focus) return;
		const target = focus.startsWith("page-")
			? document.getElementById(focus)
			: focus === "reply"
				? document.querySelector<HTMLElement>(
						".transcript:not([hidden]) textarea",
					)
				: focus === "title"
					? document.querySelector<HTMLElement>('[aria-label="Page title"]')
					: null;
		// On narrow windows an open conversation hides the editor.
		const preferred =
			target ?? document.querySelector<HTMLElement>(".cm-content");
		const visible = preferred?.checkVisibility({ visibilityProperty: true })
			? preferred
			: document.querySelector<HTMLElement>(
					'.chat-views [aria-pressed="true"]',
				);
		(visible ?? document.getElementById("new-page"))?.focus({
			preventScroll: true,
		});
	});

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

	const { active, loaded, failure, dirty, busy } = workspace;
	const { failed } = workspace.drafts;
	const reason = active && failed.get(active.id);
	const saveMessage = reason
		? saveErrors[reason]
		: failed.size === 1
			? "1 save needs attention"
			: `${failed.size} saves need attention`;
	return (
		<div className="layout" data-pages-loaded={loaded}>
			<aside
				onKeyDown={(e) => {
					if (
						e.ctrlKey &&
						e.key === "z" &&
						!(e.target as Element).closest("dialog")
					) {
						e.preventDefault();
						if (!e.repeat) workspace.restore();
					}
				}}
			>
				<header>
					<Icon name="rig" />
					Rig
				</header>
				<div className="label">
					Pages
					<button
						type="button"
						id="new-page"
						aria-label="New page"
						title="New root page"
						disabled={!loaded || !!failure}
						onClick={() => workspace.create(null)}
					>
						<Icon name="plus" />
					</button>
				</div>
				<PageTree workspace={workspace} />
				{workspace.undo !== null && (
					<button
						type="button"
						className="undo"
						disabled={!!failure || busy}
						onClick={() => workspace.restore()}
					>
						Undo deletion <kbd>Ctrl Z</kbd>
					</button>
				)}
				<Incidents loaded={loaded} openFailed={failure === "open"} />
			</aside>
			<main>
				<TabBar workspace={workspace} />
				<section className="document" inert={workspace.frozen}>
					{active ? (
						<Editor key={active.id} page={active} sessions={sessions} />
					) : (
						<div className="empty">
							{loaded ? (
								<>
									<Icon name="page" />
									<h1>
										{workspace.pages.length
											? "No open tabs"
											: workspace.undo !== null
												? "No pages"
												: "Create your first page"}
									</h1>
									<button
										type="button"
										disabled={!!failure}
										onClick={() => workspace.create(null)}
									>
										<Icon name="plus" />
										New page
									</button>
								</>
							) : (
								!failure && "Opening pages…"
							)}
						</div>
					)}
				</section>
				<footer>
					{failure ? (
						<div role="alert">
							{failure === "save" ? saveMessage : `Couldn’t ${errors[failure]}`}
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
					) : workspace.staleDeletion ? (
						<div role="alert">
							Branch changed. Nothing deleted.
							<button type="button" onClick={() => workspace.dismissNotice()}>
								Dismiss
							</button>
						</div>
					) : workspace.working ? (
						<output>Checking conversation…</output>
					) : workspace.operation ? (
						<output>{progress[workspace.operation]}</output>
					) : (
						active && (
							<output>
								{dirty || replies.dirty ? (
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
	);
}

const element = document.getElementById("root");
if (!element) throw new Error("Missing root");
const root = createRoot(element);
const render = () => root.render(<App />);
const workspace = new Workspace((mode) =>
	mode === "commit" ? flushSync(render) : render(),
);

workspace.capture = () => {
	captureEditor?.();
	const active = document.activeElement;
	const tree = document.querySelector("nav")?.scrollTop ?? 0;
	const focus = active?.matches(".page")
		? active.id
		: active?.matches(".composer textarea")
			? "reply"
			: active?.matches('[aria-label="Page title"]')
				? "title"
				: "markdown";
	return { tree, focus };
};
