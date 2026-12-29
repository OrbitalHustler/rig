import {
	type Ref,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { Workspace } from "../workspace";
import { attached, type Catalog, type Management, releaseOf } from "./Manager";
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

// Documents owns selection. Mounting this view begins a visit and leaving
// it parks the guest. A release switch remounts within the same visit.
export function useApplication(
	node: number | undefined,
	catalog: Catalog | null | undefined,
	workspace: Workspace,
) {
	const apps = window.localApps;
	const [fixture] = useState(() =>
		node !== undefined && apps && "lookup" in apps ? apps.lookup(node) : null,
	);
	const focus = useRef<(() => void) | null>(null);
	if (node === undefined || !apps) return;
	const instance = catalog && attached(catalog, node);
	const release = instance && releaseOf(catalog.releases, instance);
	const name = fixture?.name ?? release?.name ?? instance?.app;
	if (!name) return;
	return {
		id: instance?.id ?? String(node),
		name,
		version: instance?.version,
		open: fixture?.work || instance?.default === "app",
		focus: () => focus.current?.(),
		view: (
			<Work
				node={node}
				workspace={workspace}
				focus={focus}
				selection={instance ? `${instance.id}@${instance.version}` : undefined}
				fixture={fixture}
			/>
		),
	};
}

function Work({
	node,
	workspace,
	selection,
	fixture,
	focus,
}: {
	node: number;
	workspace: Workspace;
	selection?: string;
	fixture: Attachment | null;
	focus: Ref<() => void>;
}) {
	const apps = window.localApps;
	const [visit, show] = useState(() => crypto.randomUUID());
	useImperativeHandle(focus, () => () => apps?.focus(visit), [visit]);
	const [version, setVersion] = useState("");
	const [restart, setRestart] = useState(false);
	const [failure, fail] = useState("");
	const [notice, report] = useState("");
	const slot = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (!apps || !slot.current) return;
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

	function retry() {
		fail("");
		report("");
		setVersion("");
		show(crypto.randomUUID());
	}
	return (
		<div className="app-stage">
			{apps && fixture && "switchTo" in apps && version && (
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
			{notice && (
				<div role="alert" className="app-notice">
					{notice}
				</div>
			)}
			<div className="app-slot" ref={slot}>
				{failure ? (
					<div role="alert">
						{failure}{" "}
						{!restart && (
							<button type="button" onClick={retry}>
								Retry
							</button>
						)}
					</div>
				) : (
					!version && "Opening…"
				)}
			</div>
		</div>
	);
}
