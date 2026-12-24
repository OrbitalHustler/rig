import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ReaderSetting } from "../handover";
import type { Workspace } from "../workspace";

declare global {
	interface Window {
		rigWorkspace?: Workspace;
		detachRig?: () => void;
	}
}

// Both bundled documents have one event loop. Transfer input synchronously,
// keeping the draft and its save queue in place.
function editors() {
	const views = new Map<string, Set<symbol>>();
	const changed = new Set<() => void>();
	function publish() {
		for (const notify of changed) notify();
	}
	return {
		subscribe(fn: () => void) {
			changed.add(fn);
			return () => {
				changed.delete(fn);
			};
		},
		active(key: string, token: symbol) {
			const first = views.get(key)?.values().next().value;
			return !first || first === token;
		},
		join(key: string, token: symbol) {
			const group = views.get(key) ?? new Set<symbol>();
			views.set(key, group);
			group.add(token);
			publish();
			return () => {
				group.delete(token);
				if (!group.size) views.delete(key);
				publish();
			};
		},
		take(key: string, token: symbol) {
			const group = views.get(key);
			if (!group?.has(token)) return;
			const others = [...group];
			group.clear();
			group.add(token);
			for (const x of others) group.add(x);
			publish();
		},
	};
}
declare global {
	interface Window {
		rigEditors?: ReturnType<typeof editors>;
	}
}
const registry: ReturnType<typeof editors> =
	(window.location.protocol === "file:" && window.opener?.rigEditors) ||
	editors();
window.rigEditors = registry;
export function useEditor(key: string, take = false) {
	const [token] = useState(() => Symbol());
	useLayoutEffect(() => registry.join(key, token), [key, token]);
	useLayoutEffect(() => {
		if (take) registry.take(key, token);
	}, [key, token, take]);
	const active = useSyncExternalStore(registry.subscribe, () =>
		registry.active(key, token),
	);
	return active ? null : (
		<button
			type="button"
			className="edit-here"
			onClick={() => registry.take(key, token)}
		>
			Edit here
		</button>
	);
}

export function Windows({ workspace: w }: { workspace: Workspace }) {
	const menu = useRef<HTMLDivElement>(null);
	const child = useRef<Window | null>(null);
	const [failed, fail] = useState(false);
	const open = () => {
		menu.current?.hidePopover();
		if (w.second && !failed) window.pages.frame("other");
		else if (!w.second) w.newWindow();
		else fail(false);
	};
	useLayoutEffect(() => {
		if (w !== w.primary) return;
		if (w.second && !child.current && !failed) {
			child.current = window.open(location.href, "rig-second");
			if (!child.current) fail(true);
		} else if (!w.second && child.current) {
			child.current.detachRig?.();
			child.current = null;
			window.pages.frame("single");
		}
	}, [w, w.second, failed]);
	useLayoutEffect(() => {
		function key(e: KeyboardEvent) {
			if (
				e.ctrlKey &&
				e.shiftKey &&
				e.key.toLowerCase() === "n" &&
				!e.altKey &&
				!e.isComposing &&
				!document.querySelector("dialog[open]")
			) {
				e.preventDefault();
				if (!e.repeat) open();
			}
		}
		window.addEventListener("keydown", key, true);
		return () => window.removeEventListener("keydown", key, true);
	});
	return (
		<>
			<button
				type="button"
				className="rig-menu"
				aria-label="Rig windows"
				popoverTarget="window-menu"
			>
				R
			</button>
			<div ref={menu} id="window-menu" popover="auto" className="window-menu">
				<button type="button" disabled={!w.canNavigate} onClick={open}>
					{failed
						? "Retry opening window"
						: w.second
							? "Go to other window"
							: "New window"}{" "}
					<kbd>Ctrl Shift N</kbd>
				</button>
				{w.second && (
					<button
						type="button"
						disabled={!w.canNavigate}
						onClick={() => {
							menu.current?.hidePopover();
							w.single();
						}}
					>
						Use one window
					</button>
				)}
				<ReaderSetting see={w.see} />
			</div>
		</>
	);
}
