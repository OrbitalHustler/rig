import { chat, type Group, rank } from "../beside/related";
import type { Conversation, NodeRef, Target } from "../dashboard/contract";
import { branches } from "../dashboard/groups";

export type NodeMiddle = {
	node: NodeRef;
	path: NodeRef[];
	ended: string[];
	index: () => void;
};
export const page = (node: NodeRef): Target => ({
	kind: "node",
	id: node.id,
	name: node.name,
});
export function inside(
	{ node, ended }: Pick<NodeMiddle, "node" | "ended">,
	rows: Conversation[],
	now: number,
) {
	const here = (r: Conversation) =>
		r.nodes.some((path) => path.at(-1)?.id === node.id);
	const moved = (r: Conversation) => ended.includes(r.id) && !here(r);
	const { roots, visit } = branches(rows);
	const order = roots.flatMap((root) => visit(root, [])).map((l) => l.row);
	const shown = new Set<string>();
	const groups: Group[] = [];
	function add(name: string, list: Conversation[], form?: Group["form"]) {
		const cards = [];
		for (const row of list) {
			if (shown.has(row.id)) continue;
			const lines = visit(row, []).filter((l) => !shown.has(l.row.id));
			for (const line of lines) shown.add(line.row.id);
			cards.push({ target: chat(row), lines });
		}
		if (cards.length)
			groups.push({
				name,
				cards: cards.sort((a, b) => rank(a) - rank(b)),
				limit: 4,
				form,
			});
	}
	const live = order.filter((r) => r.activity !== "Done");
	const done = order
		.filter((r) => r.activity === "Done")
		.sort((a, b) => (b.since ?? 0) - (a.since ?? 0));
	const recent = (r: Conversation) =>
		r.since !== null && now - r.since < 3 * 86400;
	add("Here now", live.filter(here));
	add(
		"Finished lately",
		done.filter((r) => here(r) && recent(r)),
		"line",
	);
	add("Moved elsewhere", live.filter(moved));
	add(
		"Older",
		done.filter((r) => here(r) || moved(r)),
		"older",
	);
	return groups;
}
