import type { Page } from "./workspace";

export type Tree = { treeVersion: number; pages: Page[]; undo: number | null };
export type Move = {
	kind: "move";
	roots: number[];
	parent: number | null;
	before: number | null;
};
export type Branches = { roots: number[]; expected: number[] };
export type Deletion = Branches & { kind: "delete" };
export type Change = Move | Deletion | { kind: "restore"; id: number };
export type Placement = "before" | "after" | "inside";
export type Direction = "up" | "down" | "indent" | "outdent";

export function outline<
	Id extends number | string,
	T extends { id: Id; parent: Id | null },
>(pages: T[], collapsed: Set<Id>) {
	const byId = new Map(pages.map((page) => [page.id, page]));
	const children = Map.groupBy(pages, (page) => page.parent);
	function* ancestors(id: Id): Generator<Id> {
		let parent = byId.get(id)?.parent;
		while (parent != null) {
			yield parent;
			parent = byId.get(parent)?.parent;
		}
	}
	function* walk(
		parent: Id | null = null,
		includeCollapsed = false,
	): Generator<Id> {
		for (const page of children.get(parent) ?? []) {
			yield page.id;
			if (includeCollapsed || !collapsed.has(page.id))
				yield* walk(page.id, includeCollapsed);
		}
	}
	return { byId, children, ancestors, walk };
}

export function indexTree(pages: Page[], collapsed: Set<number>) {
	const { byId, children, ancestors, walk } = outline<number, Page>(
		pages,
		collapsed,
	);
	function adjacent(page: Page, offset: number, shown?: Set<number>) {
		const all = children.get(page.parent);
		const siblings = shown ? all?.filter((p) => shown.has(p.id)) : all;
		if (!siblings) return;
		return siblings[
			siblings.findIndex((sibling) => sibling.id === page.id) + offset
		];
	}
	// Drag, shortcuts and menu actions all resolve to the same stable anchor.
	function drop(
		id: number | Branches,
		target: Page | null,
		placement: Placement,
	): Move | undefined {
		if (typeof id !== "number") {
			if (!target || placement !== "inside" || id.expected.includes(target.id))
				return;
			return { kind: "move", roots: id.roots, parent: target.id, before: null };
		}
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
		return { kind: "move", roots: [id], parent, before };
	}
	function step(page: Page, direction: Direction, shown: Set<number>) {
		if (direction === "outdent") {
			const parent = page.parent === null ? undefined : byId.get(page.parent);
			return parent && shown.has(parent.id)
				? drop(page.id, parent, "after")
				: undefined;
		}
		const target = adjacent(page, direction === "down" ? 1 : -1, shown);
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
	function branches(ids: Set<number>): Branches {
		const roots: number[] = [];
		const expected = new Set<number>();
		for (const id of walk(null, true)) {
			if (!ids.has(id) || expected.has(id)) continue;
			roots.push(id);
			expected.add(id);
			for (const child of walk(id, true)) expected.add(child);
		}
		return { roots, expected: [...expected] };
	}
	return {
		byId,
		children,
		visible: () => walk(),
		walk,
		branches,
		ancestors,
		drop,
		step,
	};
}

export function nameOf(page: Pick<Page, "title">) {
	return page.title.trim() || "Untitled";
}
