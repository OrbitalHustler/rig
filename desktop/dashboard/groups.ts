import type { Conversation, NodeRef, Section } from "./contract";

import { urgency as sections, attention as urgent } from "./generated";
export const attention = (row: Pick<Conversation, "section">) =>
	urgent.includes(row.section);
export type Line = {
	paths: NodeRef[][];
	row: Conversation;
	depth: number;
	ancestors: string[];
};
export type Team = {
	root: Conversation;
	lines: Line[];
	count: number;
	since: number | null;
};
type Group = { nodes: NodeRef[]; teams: Team[] };

export function branches(rows: Conversation[]) {
	const byId = new Map(rows.map((row) => [row.id, row]));
	const children = new Map<string, Conversation[]>();
	const roots: Conversation[] = [];
	for (const row of rows) {
		const parent = row.pilot && byId.get(row.pilot);
		if (
			!parent ||
			parent.section === "Done recently" ||
			row.section === "Done recently"
		)
			roots.push(row);
		else {
			const list = children.get(parent.id) ?? [];
			list.push(row);
			children.set(parent.id, list);
		}
	}
	function visit(
		row: Conversation,
		ancestors: string[],
		parent?: Conversation,
	): Line[] {
		const inherited = new Set(parent?.nodes.map((path) => path.at(-1)?.id));
		const paths = row.nodes.filter((path) => !inherited.has(path.at(-1)?.id));
		return [
			{ row, paths, depth: ancestors.length, ancestors },
			...(children.get(row.id) ?? []).flatMap((child) =>
				visit(child, [...ancestors, row.id], row),
			),
		];
	}
	return { byId, children, roots, visit };
}
export function groups(rows: Conversation[]) {
	const { roots, visit } = branches(rows);
	const bySection = new Map<Section, Team[]>();
	for (const root of roots) {
		const lines = visit(root, []);
		const section = sections.find((s) =>
			lines.some((l) => l.row.section === s),
		);
		if (!section) continue;
		const times = lines.flatMap(({ row }) =>
			row.section === section && row.since !== null ? [row.since] : [],
		);
		const since = times.length
			? section === "Your turn"
				? Math.min(...times)
				: Math.max(...times)
			: null;
		const teams = bySection.get(section) ?? [];
		teams.push({
			root,
			lines,
			count: lines.filter((l) => l.row.section === section).length,
			since,
		});
		bySection.set(section, teams);
	}
	return sections.flatMap((section) => {
		const teams = bySection.get(section);
		if (!teams) return [];
		const grouped = new Map<string, Group>();
		teams.sort((a, b) =>
			a.since === null
				? Number(b.since !== null)
				: b.since === null
					? -1
					: section === "Your turn"
						? a.since - b.since
						: b.since - a.since,
		);
		for (const team of teams) {
			const nodes =
				section === "Done recently"
					? []
					: [
							...new Map(
								team.root.nodes.map(([top]) => [top.id, top]),
							).values(),
						];
			const key = JSON.stringify(nodes.map((n) => n.id));
			const group = grouped.get(key) ?? { nodes, teams: [] };
			group.teams.push(team);
			grouped.set(key, group);
		}
		return [
			{
				section,
				groups: [...grouped.values()],
				count: teams.reduce((n, t) => n + t.count, 0),
			},
		];
	});
}

export function reasonText(row: Pick<Conversation, "reason" | "questions">) {
	const count = row.questions;
	if (!count) return row.reason;
	const words = `${count} question${count === 1 ? "" : "s"}`;
	return row.reason === "Needs an answer" ? words : `${words} · ${row.reason}`;
}
