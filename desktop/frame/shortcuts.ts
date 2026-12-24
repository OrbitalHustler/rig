import { useEffect } from "react";
import type { Action, Layout } from "./navigation";
import type { Space } from "./spaces";

export function useShortcuts(
	layout: Layout,
	list: Space[],
	send: (a: Action) => void,
	find: () => void,
	narrow: () => void,
	start: () => void,
) {
	useEffect(() => {
		function mouse(e: MouseEvent) {
			if (e.button !== 3 && e.button !== 4) return;
			e.preventDefault();
			if (!document.querySelector("dialog[open]"))
				send({ type: e.button === 3 ? "back" : "forward" });
		}
		function key(e: KeyboardEvent) {
			if (e.defaultPrevented || e.isComposing) return;
			const typing =
				e.target instanceof HTMLElement &&
				(e.target.matches("input,textarea,select") ||
					e.target.isContentEditable);
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				(e.key === "ArrowLeft" || e.key === "ArrowRight")
			) {
				const left = e.key === "ArrowLeft";
				if (typing) {
					if (!/Mac/.test(navigator.platform)) {
						e.preventDefault();
						window
							.getSelection()
							?.modify(
								e.shiftKey ? "extend" : "move",
								left ? "backward" : "forward",
								"word",
							);
					}
					return;
				}
				e.preventDefault();
				if (!document.querySelector("dialog[open]"))
					send({ type: left ? "back" : "forward" });
				return;
			}
			if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
				if (e.code === "KeyK") {
					e.preventDefault();
					if (!e.repeat) find();
				}
				if (e.code === "KeyB" && !document.querySelector("dialog[open]")) {
					e.preventDefault();
					narrow();
				}
				return;
			}
			if (
				document.querySelector("dialog[open]") ||
				!e.altKey ||
				e.ctrlKey ||
				e.metaKey ||
				(typing && /Mac/.test(navigator.platform))
			)
				return;
			const { space, id } = layout.current;
			const n = Number(e.code.match(/^Digit([1-9])$/)?.[1]) - 1;
			const i = list.findIndex((s) => s.id === space);
			function go(space?: string) {
				if (space) send({ type: "space", space });
			}
			if (n >= 0) {
				if (e.shiftKey) go(list[n]?.id);
				else {
					const t = layout.tabs.filter((t) => t.space === space)[n];
					if (t) send({ type: "select", id: t.id });
				}
			} else if (e.shiftKey && ["ArrowDown", "ArrowUp"].includes(e.key))
				go(
					list[
						(i + list.length + (e.key === "ArrowDown" ? 1 : -1)) % list.length
					].id,
				);
			else if (e.code === "Backquote") go(layout.previous);
			else if (e.code === "KeyN") start();
			else if (e.code === "KeyW") {
				if (layout.current.middle && !e.repeat) send({ type: "close", id });
			} else if (e.code === "KeyT") {
				if (!e.repeat) find();
			} else if (e.code === "KeyC" || e.code === "KeyV")
				send({
					type: "dashboard",
					id: e.code === "KeyC" ? "Conversations" : "Nodes",
				});
			else return;
			e.preventDefault();
		}
		window.addEventListener("mouseup", mouse, true);
		window.addEventListener("keydown", key);
		return () => {
			window.removeEventListener("mouseup", mouse, true);
			window.removeEventListener("keydown", key);
		};
	});
}
