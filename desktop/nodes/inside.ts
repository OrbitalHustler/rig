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
	visitors = new Set<string>(),
	main = new Set<string>(),
) {
	const here: Conversation[] = [];
	const recent: Conversation[] = [];
	const moved: Conversation[] = [];
	const older: Conversation[] = [];
	const { roots, children } = branches(rows);
	const departed = new Set(ended);
	// Only a worker without its own visit inherits its pilot's section.
	function place(row: Conversation, section?: Conversation[]) {
		const done = row.activity === "Done";
		if (row.nodes.some((path) => path.at(-1)?.id === node.id)) {
			if (!done || main.has(row.id)) section = here;
			else
				section =
					row.since !== null && now - row.since < 3 * 86400 ? recent : older;
		} else if (departed.has(row.id)) section = done ? older : moved;
		section?.push(row);
		for (const child of children.get(row.id) ?? []) place(child, section);
	}
	for (const root of roots) place(root);

	const groups: Group[] = [];
	function add(name: string, list: Conversation[], form?: Group["form"]) {
		if (!list.length) return;
		const { roots, visit } = branches(list);
		const cards = roots.map((row) => ({
			target: chat(row),
			lines: visit(row, []),
		}));
		groups.push({
			name,
			cards: cards.sort((a, b) => rank(a) - rank(b)),
			limit: 4,
			form,
		});
	}
	const newest = (a: Conversation, b: Conversation) =>
		(b.since ?? 0) - (a.since ?? 0);
	const visiting = new Set<string>();
	const current = branches(here);
	function classify(row: Conversation, away: boolean) {
		if (away) visiting.add(row.id);
		for (const child of current.children.get(row.id) ?? [])
			classify(child, away);
	}
	for (const root of current.roots) classify(root, visitors.has(root.id));
	add(
		"Conversations",
		here.filter((r) => !visiting.has(r.id)),
	);
	add(
		"Also working here",
		here.filter((r) => visiting.has(r.id)),
	);
	add("Finished lately", recent.sort(newest), "line");
	add("Moved elsewhere", moved);
	add("Older", older.sort(newest), "older");
	return groups;
}
