import type { Page } from "./workspace";

export type Tree = { pages: Page[]; undo: number | null };
export type Move = {
	kind: "move";
	id: number;
	parent: number | null;
	before: number | null;
};
export type Deletion = { kind: "delete"; id: number; expected: number[] };
export type Change = Move | Deletion | { kind: "restore"; id: number };
export type Placement = "before" | "after" | "inside";
export type Direction = "up" | "down" | "indent" | "outdent";

export function indexTree(pages: Page[], collapsed: Set<number>) {
	const byId = new Map(pages.map((page) => [page.id, page]));
	const children = Map.groupBy(pages, (page) => page.parent);
	function* ancestors(id: number): Generator<number> {
		let parent = byId.get(id)?.parent;
		while (parent != null) {
			yield parent;
			parent = byId.get(parent)?.parent;
		}
	}
	function* walk(
		parent: number | null = null,
		includeCollapsed = false,
	): Generator<number> {
		for (const page of children.get(parent) ?? []) {
			yield page.id;
			if (includeCollapsed || !collapsed.has(page.id))
				yield* walk(page.id, includeCollapsed);
		}
	}
	function adjacent(page: Page, offset: number) {
		const siblings = children.get(page.parent);
		if (!siblings) return;
		return siblings[
			siblings.findIndex((sibling) => sibling.id === page.id) + offset
		];
	}
	// Drag, shortcuts and menu actions all resolve to the same stable anchor.
	function drop(
		id: number,
		target: Page | null,
		placement: Placement,
	): Move | undefined {
		const page = byId.get(id);
		if (!page || target?.id === id) return;
		if (target && [...ancestors(target.id)].includes(id)) return;
		const parent = target
			? placement === "inside"
				? target.id
				: target.parent
			: null;
		let before = null;
		if (target && placement === "before") before = target.id;
		if (target && placement === "after")
			before = adjacent(target, 1)?.id ?? null;
		if (
			before === id ||
			(page.parent === parent && (adjacent(page, 1)?.id ?? null) === before)
		)
			return;
		return { kind: "move", id, parent, before };
	}
	function step(page: Page, direction: Direction) {
		if (direction === "outdent") {
			const parent = page.parent === null ? undefined : byId.get(page.parent);
			return parent && drop(page.id, parent, "after");
		}
		const target = adjacent(page, direction === "down" ? 1 : -1);
		if (!target) return;
		return drop(
			page.id,
			target,
			direction === "indent"
				? "inside"
				: direction === "up"
					? "before"
					: "after",
		);
	}
	function deletion(id: number): Deletion {
		return { kind: "delete", id, expected: [id, ...walk(id, true)] };
	}
	return {
		byId,
		children,
		visible: () => walk(),
		deletion,
		ancestors,
		drop,
		step,
	};
}

export function nameOf(page: Page) {
	return page.title.trim() || "Untitled";
}
