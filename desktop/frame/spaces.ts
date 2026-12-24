import type { Conversation, Target } from "../dashboard/contract";
import { urgency } from "../dashboard/generated";
import { attention, groups } from "../dashboard/groups";
import { many, type Nodes } from "../nodes/generated";
import { outline } from "../tree";

const picks: Record<string, string[]> = {
	All: [],
	Editor: ["9", "11"],
	"Live pages": ["8"],
	Kitchen: ["2"],
	Money: ["13"],
	Move: ["21"],
};
export type Choice = {
	id: string;
	name: string;
	roots: string[];
	chats: string[];
	pins: Target[];
	held?: Target;
};
export function choice(id: string, name: string, roots: string[] = []): Choice {
	return { id, name, roots, chats: [], pins: [] };
}
export function defaults(lot: boolean) {
	return Object.entries(picks)
		.filter(([id]) => lot || id !== "Move")
		.map(([id, roots]) =>
			choice(id, id === "All" ? "All of this computer" : id, roots),
		);
}
export const full = outline(many.tree, new Set<string>());
const ordered = Array.from(full.walk());
export function spaces(
	rows: Conversation[],
	tree: Nodes["tree"],
	choices: Choice[],
) {
	// A receipt changes where a row is shown, never which team owns it.
	const byId = new Map(rows.map((r) => [r.id, r]));
	const teams = Array.from(
		Map.groupBy(rows, (row) => {
			let root = row;
			while (root.pilot) {
				const parent = byId.get(root.pilot);
				if (!parent) break;
				root = parent;
			}
			return root.id;
		}).values(),
	);
	const people = urgency.flatMap((section) =>
		rows
			.filter((r) => r.section === section && r.activity !== "Done")
			.flatMap((row) => {
				let owner = row;
				while (!owner.nodes.length && owner.pilot) {
					const pilot = byId.get(owner.pilot);
					if (!pilot) break;
					owner = pilot;
				}
				if (owner !== row && !attention(row)) return [];
				return [
					{
						...row,
						nodes: owner.nodes.flatMap((path) =>
							path.slice(-1).map((n) => n.id),
						),
					},
				];
			}),
	);
	return choices.map((pick) => {
		const { roots } = pick;
		const why = new Map<string, string>();
		for (const id of ordered) {
			const parent = Array.from(full.ancestors(id)).find((n) =>
				roots.includes(n),
			);
			if (parent) why.set(`node/${id}`, full.byId.get(parent)?.name ?? parent);
		}
		const ids = new Set(
			ordered.filter(
				(id) =>
					pick.id === "All" || roots.includes(id) || why.has(`node/${id}`),
			),
		);
		const inside = teams
			.filter((team) => {
				if (pick.id === "All") return true;
				const source = team.find(
					(r) =>
						pick.chats.includes(r.id) ||
						r.nodes.some((p) => ids.has(p.at(-1)?.id ?? "")),
				);
				if (!source) return false;
				for (const row of team) {
					const node = row.nodes
						.find((p) => ids.has(p.at(-1)?.id ?? ""))
						?.at(-1);
					if (!pick.chats.includes(row.id))
						why.set(`conversation/${row.id}`, node?.name ?? source.name);
				}
				return true;
			})
			.flat();
		const members = new Set(inside.map((r) => r.id));
		const snapshot: Nodes = {
			tree: tree
				.filter((n) => ids.has(n.id))
				.map((n) =>
					n.parent && !ids.has(n.parent) ? { ...n, parent: null } : n,
				),
			people: people
				.filter((r) => members.has(r.id))
				.map((r) => ({ ...r, nodes: r.nodes.filter((id) => ids.has(id)) })),
		};
		return {
			...pick,
			why,
			snapshot,
			rows: inside,
			needs: inside.filter(attention).length,
			busy: inside.filter((r) => r.activity === "Working").length,
		};
	});
}
export type Space = ReturnType<typeof spaces>[number];
export function lists(space: Space, all: Space, middle?: Target) {
	const here = middle?.kind === "conversation" ? middle.id : undefined;
	const lines = (rows: Conversation[]) =>
		groups(rows)
			.flatMap((s) => s.groups.flatMap((g) => g.teams))
			.filter((t) => t.root.activity !== "Done" || t.root.id === here);
	const teams = lines(space.rows);
	if (here && !space.rows.some((r) => r.id === here))
		teams.push(
			...lines(all.rows).filter((t) => t.lines.some((l) => l.row.id === here)),
		);
	const chats = teams.flatMap((t) => t.lines);
	const trail = chats.find((l) => l.row.id === here)?.ancestors ?? [];
	const node = middle?.kind === "node" ? middle.id : undefined;
	const ancestors = node ? Array.from(full.ancestors(node)) : [];
	let tree = space.snapshot.tree;
	if (node && !tree.some((n) => n.id === node)) {
		const root = ancestors.at(-1) ?? node;
		const branch = new Set([root, ...full.walk(root)]);
		tree = [
			...tree.filter((n) => !branch.has(n.id)),
			...all.snapshot.tree.filter((n) => branch.has(n.id)),
		];
	}
	const index = outline(tree, new Set<string>());
	const urgent = new Set(
		space.snapshot.people.filter(attention).flatMap((r) => r.nodes),
	);
	const nodes = Array.from(index.walk()).flatMap((id) => {
		const item = index.byId.get(id);
		return item
			? [
					{
						item,
						depth: Array.from(index.ancestors(id)).length,
						alert: urgent.has(id),
						ancestor: ancestors.includes(id),
					},
				]
			: [];
	});
	return { chats, trail, nodes };
}
