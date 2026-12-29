import {
	type ReactNode,
	type Ref,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { Workspace } from "../workspace";
import {
	appError,
	attached,
	type Catalog,
	type Management,
	releaseOf,
} from "./Manager";
import "./work.css";

type Attachment = { name: string; work: boolean; versions: string[] };
type Message =
	| { open: number; key: string }
	| { shortcut: KeyboardEventInit }
	| { error: string; restart?: boolean }
	| { notice: string }
	| { switching: true }
	| { version: string };
type Bounds = { x: number; y: number; width: number; height: number };

declare global {
	interface Window {
		localApps?: (
			| Management
			| {
					lookup(node: number): Attachment | null;
					switchTo(visit: string, version: string): void;
			  }
		) & {
			mount(
				node: number,
				visit: string,
				receive: (message: Message) => void,
				selection?: string,
			): () => void;
			bounds(visit: string, rect: Bounds | null): void;
			focus(visit: string): void;
			claim(visit: string, key: string, accepted: boolean): boolean;
		};
	}
}

// Native views sit above the entire document, including its top layer.
// Hide for every modal or popover and track the slot through layout changes.
function track(slot: HTMLElement, place: (rect: Bounds | null) => void) {
	let previous = "";
	function measure() {
		const { left, top, right, bottom } = slot.getBoundingClientRect();
		const x = Math.ceil(left),
			y = Math.ceil(top);
		const width = Math.floor(right) - x,
			height = Math.floor(bottom) - y;
		const visible =
			width > 0 &&
			height > 0 &&
			x >= 0 &&
			y >= 0 &&
			right <= innerWidth &&
			bottom <= innerHeight &&
			slot.checkVisibility({ visibilityProperty: true }) &&
			!slot.closest("[inert]") &&
			!document.querySelector("dialog[open], :popover-open");
		const rect = visible ? { x, y, width, height } : null;
		const next = JSON.stringify(rect);
		if (previous !== next) {
			place(rect);
			previous = next;
		}
	}
	function opening(event: Event) {
		if (event instanceof ToggleEvent && event.newState === "open") {
			previous = "null";
			place(null);
			// A handler may cancel the opening.
			queueMicrotask(measure);
		}
	}
	const resize = new ResizeObserver(measure);
	resize.observe(slot);
	const changes = new MutationObserver(measure);
	changes.observe(document.body, {
		subtree: true,
		attributes: true,
		attributeFilter: ["open", "hidden", "inert", "class", "style"],
		childList: true,
	});
	window.addEventListener("resize", measure);
	window.addEventListener("scroll", measure, true);
	document.addEventListener("beforetoggle", opening, true);
	document.addEventListener("toggle", measure, true);
	measure();
	return () => {
		resize.disconnect();
		changes.disconnect();
		window.removeEventListener("resize", measure);
		window.removeEventListener("scroll", measure, true);
		document.removeEventListener("beforetoggle", opening, true);
		document.removeEventListener("toggle", measure, true);
	};
}

export function Work({
	catalog,
	node,
	workspace,
	children,
	selectNotes,
	focusNotes,
}: {
	node: number;
	catalog: Catalog | null | undefined;
	workspace: Workspace;
	children: ReactNode;
	selectNotes: Ref<() => void>;
	focusNotes: () => void;
}) {
	const apps = window.localApps;
	// Reserve control height on first render so CodeMirror restores scroll
	// against the actual viewport, including on return from another space.
	const [fixture] = useState(() =>
		apps && "lookup" in apps ? apps.lookup(node) : null,
	);
	const issue = appError(catalog, node);
	const instance = catalog && attached(catalog, node);
	const selection = instance ? `${instance.id}@${instance.version}` : undefined;
	const release = instance && releaseOf(catalog.releases, instance);
	const name = fixture?.name ?? release?.name ?? instance?.app;
	const [identity, identify] = useState(instance?.id);
	const [visit, show] = useState<string>(() =>
		fixture?.work || instance?.default === "app" ? crypto.randomUUID() : "",
	);
	const [version, setVersion] = useState("");
	const [restart, setRestart] = useState(false);
	const [failure, fail] = useState("");
	const [notice, report] = useState("");
	const slot = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (!visit || !apps || !slot.current) return;
		const nav = workspace.navigation;
		let visible = false;
		const unmount = apps.mount(
			node,
			visit,
			(msg) => {
				if ("open" in msg) {
					const ok =
						visible &&
						nav === workspace.navigation &&
						workspace.active?.id === node &&
						workspace.canNavigate &&
						workspace.pages.some((p) => p.id === msg.open && p.parent === node);
					if (apps.claim(visit, msg.key, ok)) {
						workspace.select(msg.open);
						document
							.querySelector<HTMLInputElement>(
								'.document [aria-label="Node title"]',
							)
							?.focus();
					}
				} else if ("shortcut" in msg) {
					window.dispatchEvent(
						new KeyboardEvent("keydown", { ...msg.shortcut, cancelable: true }),
					);
				} else if ("version" in msg) setVersion(msg.version);
				else if ("notice" in msg) report(msg.notice);
				else if ("error" in msg) {
					setVersion("");
					setRestart(!!msg.restart);
					fail(msg.error);
				} else {
					fail("");
					setVersion("");
					report("");
				}
			},
			selection,
		);
		const stop = track(slot.current, (rect) => {
			visible = !!rect;
			apps.bounds(visit, rect);
		});
		return () => {
			stop();
			unmount();
		};
	}, [node, visit, workspace, selection]);

	function choose(app: boolean) {
		fail("");
		report("");
		setVersion("");
		show(app ? crypto.randomUUID() : "");
	}
	useImperativeHandle(visit ? selectNotes : null, () => () => choose(false));
	// A new attachment must never interrupt typing. Apply its default on
	// the next visit. Default changes and upgrades keep this visit intact.
	if (identity !== instance?.id) {
		identify(instance?.id);
		show("");
		fail("");
		report("");
		setVersion("");
	}
	return (
		<>
			{apps && name && (
				<div className="app-controls">
					<button type="button" aria-pressed={!visit} onClick={focusNotes}>
						Notes
					</button>
					<button
						type="button"
						aria-pressed={!!visit}
						onClick={() => (visit ? apps.focus(visit) : choose(true))}
					>
						<span title={name}>{name}</span>
					</button>
					{visit && (
						<button
							type="button"
							className="app-conversations"
							aria-label="Show node conversations"
							onClick={(event) => {
								const pane = event.currentTarget.closest(".node-work");
								focusNotes();
								pane
									?.querySelector<HTMLElement>(
										".node-start textarea, .here button:enabled",
									)
									?.focus();
							}}
						>
							Conversations
						</button>
					)}
					{instance && (
						<span className="app-pin" title={instance.version}>
							v{instance.version}
						</span>
					)}
					{fixture && "switchTo" in apps && visit && version && (
						<select
							aria-label="App version"
							value={version}
							onChange={(event) => apps.switchTo(visit, event.target.value)}
						>
							{fixture.versions.map((v) => (
								<option key={v} value={v}>
									v{v}
								</option>
							))}
						</select>
					)}
				</div>
			)}
			{issue && (
				<div role="alert" className="app-notice">
					{issue}
				</div>
			)}
			{notice && (
				<div role="alert" className="app-notice">
					{notice}
				</div>
			)}
			<div className="app-stage">
				<div className="app-notes" inert={!!visit}>
					{children}
				</div>
				{visit && (
					<div className="app-slot" ref={slot}>
						{failure ? (
							<div role="alert">
								{failure}{" "}
								{!restart && (
									<button type="button" onClick={() => choose(true)}>
										Retry
									</button>
								)}
							</div>
						) : (
							!version && "Opening…"
						)}
					</div>
				)}
			</div>
		</>
	);
}
