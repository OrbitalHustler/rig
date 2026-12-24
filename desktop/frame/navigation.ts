import type { Selection } from "../beside/Beside";
import { key } from "../beside/related";
import type { Target } from "../dashboard/contract";

type Desk = "Conversations" | "Nodes";
type Place = { space: string; id: string; middle?: Target; right?: Selection };
type Tab = Place & { middle: Target; name?: string };
export type Layout = {
	current: Place;
	tabs: Tab[];
	last: Record<string, string>;
	back: Place[];
	forward: Place[];
	next: number;
	previous?: string;
	closed?: { tab: Tab; index: number };
};
export const initial: Layout = {
	current: { space: "All", id: "Conversations" },
	tabs: [],
	last: {},
	back: [],
	forward: [],
	next: 1,
};
export type Action =
	| { type: "space"; space: string }
	| { type: "dashboard"; id: Desk }
	| {
			type: "open";
			space?: string;
			target: Target;
			mode?: "middle" | "background";
			replace?: boolean;
	  }
	| { type: "right"; right?: Selection }
	| { type: "select" | "close"; id: string }
	| { type: "rename"; id: string; name: string }
	| { type: "undo" | "expire" }
	| { type: "drop"; space: string }
	| { type: "back" | "forward" };

function arrive(s: Layout, p: Place): Layout {
	return {
		...s,
		current: p,
		previous: p.space === s.current.space ? s.previous : s.current.space,
		last: { ...s.last, [p.space]: p.id },
		tabs: s.tabs.map((t) =>
			t.id === p.id && p.middle
				? { ...t, middle: p.middle, right: p.right }
				: t,
		),
	};
}
export function navigate(s: Layout, a: Action): Layout {
	const { current: c, tabs } = s;
	const { space } = c;
	function go(p: Place, replace = false) {
		if (
			p.space === space &&
			p.id === c.id &&
			p.middle === c.middle &&
			p.right === c.right
		)
			return s;
		return arrive(
			{ ...s, back: replace ? s.back : [...s.back, c], forward: [] },
			p,
		);
	}
	switch (a.type) {
		case "back":
		case "forward": {
			const p = s[a.type].at(-1);
			if (!p) return s;
			const reverse = a.type === "back" ? "forward" : "back";
			return arrive(
				{
					...s,
					[a.type]: s[a.type].slice(0, -1),
					[reverse]: [...s[reverse], c],
				},
				p,
			);
		}
		case "dashboard":
			return go({ id: a.id, space });
		case "space": {
			const id = s.last[a.space] ?? "Conversations";
			return go(tabs.find((t) => t.id === id) ?? { space: a.space, id });
		}
		case "select":
			return go(tabs.find((t) => t.id === a.id) ?? c);
		case "right":
			return go({ ...c, right: a.right });
		case "open": {
			if (a.mode === "middle" && c.middle)
				return key(c.middle) === key(a.target)
					? s
					: go(
							{
								space,
								id: c.id,
								middle: a.target,
								right:
									a.target.kind === "node" && c.middle.kind === "conversation"
										? { target: c.middle }
										: undefined,
							},
							a.replace,
						);
			const destination = a.space ?? space;
			const same = (t: Tab) =>
				t.space === destination && key(t.middle) === key(a.target);
			const match = tabs.find(same);
			if (match) return a.mode === "background" ? s : go(match);
			if (s.closed && same(s.closed.tab))
				return navigate(navigate(s, { type: "undo" }), a);
			const tab = { space: destination, id: String(s.next), middle: a.target };
			const i = tabs.findIndex((t) => t.id === c.id);
			const next = tabs.slice();
			next.splice(i < 0 ? tabs.length : i + 1, 0, tab);
			const added = { ...s, tabs: next, next: s.next + 1 };
			return a.mode === "background"
				? added
				: arrive({ ...added, back: [...s.back, c], forward: [] }, tab);
		}
		case "rename":
			return {
				...s,
				tabs: tabs.map((t) =>
					t.id === a.id ? { ...t, name: a.name.trim() } : t,
				),
			};
		case "drop": {
			const keep = (p: Place) => p.space !== a.space;
			const result = {
				...s,
				tabs: tabs.filter(keep),
				back: s.back.filter(keep),
				forward: s.forward.filter(keep),
				closed: s.closed?.tab.space === a.space ? undefined : s.closed,
				previous: s.previous === a.space ? undefined : s.previous,
			};
			if (space !== a.space) return result;
			const id = s.last.All ?? "Conversations";
			return {
				...arrive(
					result,
					tabs.find((t) => t.id === id) ?? { space: "All", id },
				),
				previous: undefined,
			};
		}
		case "expire":
			return { ...s, closed: undefined };
		case "undo": {
			if (!s.closed) return s;
			const { tab, index } = s.closed;
			const next = tabs.filter((t) => t.space === tab.space)[index];
			const at = next ? tabs.indexOf(next) : tabs.length;
			return { ...s, tabs: tabs.toSpliced(at, 0, tab), closed: undefined };
		}
		case "close": {
			const mine = tabs.filter((t) => t.space === space);
			const i = mine.findIndex((t) => t.id === a.id);
			if (i < 0) return s;
			const keep = (p: Place) => p.id !== a.id;
			return arrive(
				{
					...s,
					tabs: tabs.filter(keep),
					closed: { tab: mine[i], index: i },
					back: s.back.filter(keep),
					forward: s.forward.filter(keep),
				},
				c.id === a.id
					? (mine[i + 1] ?? mine[i - 1] ?? { space, id: "Conversations" })
					: c,
			);
		}
	}
}
export function views(layout: Layout) {
	const places = [
		...layout.back,
		...layout.forward,
		...layout.tabs,
		...(layout.closed ? [layout.closed.tab] : []),
		layout.current,
	];
	// Reordering mounted panes resets Chromium scroll positions.
	const panes = new Map(
		places.map((p) => [
			[p.space, p.id, p.middle && key(p.middle)].join("/"),
			p,
		]),
	);
	return Array.from(panes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
