import type { Conversation, Target } from "../dashboard/contract";
import { urgency } from "../dashboard/generated";
import { attention, branches, type Line } from "../dashboard/groups";

export const chat = (row: Pick<Conversation, "id" | "name">): Target => ({
	kind: "conversation",
	id: row.id,
	name: row.name,
});
export const key = (target: Target) => `${target.kind}/${target.id}`;
export type Card = { target: Target; lines: Line[]; source?: Target };
export type Group = {
	name: string;
	cards: Card[];
	form?: "line" | "older";
	limit: number;
};

export function priority(card: Card) {
	const present = new Set(card.lines.map((l) => l.row.section));
	return urgency.find((s) => present.has(s));
}

export function related(main: Conversation, rows: Conversation[]) {
	const { children, byId, visit } = branches(rows);
	const covered = new Set([main.id]);
	const groups: Group[] = [];
	function add(name: string, list: Conversation[]) {
		const cards: Card[] = [];
		for (const row of list) {
			if (row.id === main.id) continue;
			const lines = visit(row, []).filter(
				(l) =>
					!l.ancestors.includes(main.id) &&
					(l.depth === 0 || !covered.has(l.row.id)),
			);
			for (const line of lines) covered.add(line.row.id);
			cards.push({ target: chat(row), lines });
		}
		if (cards.length)
			groups.push({
				name,
				cards: cards.sort((a, b) => rank(a) - rank(b)),
				limit: 4,
			});
	}
	const parent = main.pilot && byId.get(main.pilot);
	add("Reports to", parent ? [parent] : []);
	add("Working for it", children.get(main.id) ?? []);
	add(
		"Watching it",
		rows.filter((r) => r.watches.includes(main.id)),
	);
	add(
		"It watches",
		rows.filter((r) => main.watches.includes(r.id)),
	);
	const nodes = main.nodes.flatMap((path) => path.slice(-1));
	if (nodes.length)
		groups.push({
			name: "Nodes",
			limit: 3,
			cards: nodes.map((n) => ({ target: { kind: "node", ...n }, lines: [] })),
		});
	return groups;
}
export function contains(card: Card, target: Target) {
	return (
		key(card.target) === key(target) ||
		(target.kind === "conversation" &&
			card.lines.some((l) => l.row.id === target.id))
	);
}
export const alerts = (c: Card) => c.lines.filter((l) => attention(l.row));

export const rank = (card: Card) => {
	const section = priority(card);
	return section ? urgency.indexOf(section) : urgency.length;
};
