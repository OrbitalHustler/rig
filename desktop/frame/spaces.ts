import type { Conversation, PilotChange, Target } from "../dashboard/contract";
import { urgency } from "../dashboard/generated";
import { attention, attentionCount, groups } from "../dashboard/groups";
import type { Nodes } from "../nodes/generated";
import { outline } from "../tree";

export type Choice = {
	id: string;
	name: string;
	roots: string[];
	chats: string[];
	started?: string[];
	pins: Target[];
	held?: Target;
};
export function choice(id: string, name: string, roots: string[] = []): Choice {
	return { id, name, roots, chats: [], pins: [] };
}
type Member = { number?: number | null; bound?: boolean } & Pick<
	Conversation,
	"id" | "name" | "pilot" | "agent" | "nodes"
> &
	Partial<Pick<Conversation, "section" | "activity" | "reason">>;
export function membership<T extends Member>(
	rows: T[],
	tree: Nodes["tree"],
	choices: Choice[],
	requests: PilotChange[] = [],
	mail: import("../writing/generated").Message[] = [],
) {
	const full = outline(tree, new Set<string>());
	const ordered = Array.from(full.walk());
	const path = (id: string) =>
		[...full.ancestors(id)]
			.reverse()
			.concat(id)
			.map((id) => ({ id, name: full.byId.get(id)?.name ?? id }));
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
		const picked = new Set(pick.chats);
		for (const id of pick.started ?? [])
			if (!byId.get(id)?.nodes.length) picked.add(id);
		const inside = teams
			.filter((team) => {
				if (pick.id === "All") return true;
				const source = team.find(
					(r) =>
						picked.has(r.id) ||
						r.nodes.some((p) => ids.has(p.at(-1)?.id ?? "")),
				);
				if (!source) return false;
				for (const row of team) {
					const node = row.nodes
						.find((p) => ids.has(p.at(-1)?.id ?? ""))
						?.at(-1);
					if (!picked.has(row.id))
						why.set(`conversation/${row.id}`, node?.name ?? source.name);
				}
				return true;
			})
			.flat();
		const members = new Set(inside.map((r) => r.id));
		const numbers = new Set(inside.map((r) => String(r.number)));
		const pilotChanges = requests.filter(
			(c) => pick.id === "All" || numbers.has(c.worker.id),
		);
		const messages = mail.filter(
			(m) => pick.id === "All" || (m.sender && numbers.has(m.sender)),
		);
		const branch = ordered.flatMap((id) => {
			const n = full.byId.get(id);
			if (!n || !ids.has(id)) return [];
			return [n.parent && !ids.has(n.parent) ? { ...n, parent: null } : n];
		});
		return {
			...pick,
			picked,
			full,
			path,
			why,
			ids,
			members,
			tree: branch,
			rows: inside,
			pilotChanges,
			messages,
			needs: attentionCount(inside, messages.length, pilotChanges.length),
			busy: inside.filter((r) => r.activity === "Working").length,
		};
	});
}
export type Membership = ReturnType<typeof membership>[number];

export function spaces(
	rows: Conversation[],
	tree: Nodes["tree"],
	choices: Choice[],
) {
	const byId = new Map(rows.map((r) => [r.id, r]));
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
	return membership(rows, tree, choices).map((space) => ({
		...space,
		snapshot: {
			tree: space.tree,
			people: people
				.filter((r) => space.members.has(r.id))
				.map((r) => ({
					...r,
					nodes: r.nodes.filter((id) => space.ids.has(id)),
				})),
		},
	}));
}
export type Space = ReturnType<typeof spaces>[number];
export function lists(space: Space, all: Space, middle?: Target) {
	const { full } = all;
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
