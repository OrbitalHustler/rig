import type {
	Conversation,
	DashboardProps,
	NodeRef,
	Section,
} from "./contract";

import { urgency as sections, attention as urgent } from "./generated";
export const attention = (row: Pick<Conversation, "section">) =>
	urgent.includes(row.section);
type Status = Partial<Pick<Conversation, "section" | "reason">>;
export const personal = (row: Status) =>
	row.reason === "Message for you" || row.reason === "Change pilot";
export function attentionCount(rows: Status[], messages = 0, changes = 0) {
	return (
		messages +
		changes +
		rows.filter(
			(row) =>
				row.section && attention({ section: row.section }) && !personal(row),
		).length
	);
}
export function waitingText(count = 1) {
	return count === 1 ? "1 message waiting" : `${count} messages waiting`;
}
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
export function groups(
	rows: Conversation[],
	snapshot?: DashboardProps["snapshot"],
) {
	const decisions = new Map<string, number>();
	function add(id: string) {
		decisions.set(id, (decisions.get(id) ?? 0) + 1);
	}
	for (const m of snapshot?.messages ?? []) if (m.sender) add(m.sender);
	for (const c of snapshot?.pilotChanges ?? []) add(c.worker.id);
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
			count: lines.reduce((n, { row }) => {
				if (row.section !== section) return n;
				const extra = decisions.get(row.id) ?? 0;
				return n + (personal(row) ? Math.max(1, extra) : 1 + extra);
			}, 0),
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

export function reasonText(
	row: Pick<Conversation, "reason" | "questions" | "waiting">,
) {
	if (row.reason === "Messages waiting") return waitingText(row.waiting);
	const count = row.questions;
	if (!count) return row.reason;
	const words = `${count} question${count === 1 ? "" : "s"}`;
	return row.reason === "Needs an answer" ? words : `${words} · ${row.reason}`;
}
