import type { Conversation as Status } from "../dashboard/contract";
import type { Conversation, Workspace } from "../workspace";
import { inside } from "./inside";

// A settled baseline has history but no dashboard row. A new, still empty
// thread has neither. Keep it reachable while See reads its first turn.
export function linked(workspace: Workspace, page: number) {
	const snapshot = workspace.see.snapshot;
	const states = new Map(snapshot?.rows.map((s) => [s.id, s]));
	const byId = new Map(
		workspace.conversations.map((r) => [String(r.number ?? r.key), r]),
	);
	const ids = new Map(
		workspace.conversations.map((r) => [r.key, String(r.number ?? r.key)]),
	);
	const node = { id: String(page), name: "" };
	const ended: string[] = [];
	const visitors = new Set<string>();
	const projected: Status[] = [];
	for (const [id, r] of byId) {
		const state = states.get(id);
		const here = r.home === page || r.nodes.includes(page);
		if (here && r.home !== undefined && r.home !== page) visitors.add(id);
		const moved =
			!here && r.stretches?.some((s) => s.node === page && s.ended !== null);
		if (moved) ended.push(id);
		const nodes = here ? [[node]] : [];
		const since = snapshot?.settled?.[id];
		if (state) {
			// Dashboard ages measure activity. Only the receipt dates Done.
			projected.push({
				...state,
				nodes,
				since: state.activity === "Done" ? (since ?? null) : state.since,
			});
		} else {
			const settled = (!here && !moved) || since !== undefined;
			projected.push({
				id,
				name: r.name ?? "",
				nodes,
				agent: r.provider,
				turn: null,
				pilot: r.pilot && ids.get(r.pilot),
				activity: settled ? "Done" : "Idle",
				section: settled ? "Done recently" : "Member",
				reason: settled ? "Done" : "Working",
				since: since ?? null,
				watch: "catching up",
				questions: 0,
				watches: [],
				mail: [],
				action: null,
			});
		}
	}
	// Side links and promoted tabs need the whole membership, including folded cards.
	const rows: Conversation[] = [];
	const groups = inside(
		{ node, ended },
		projected,
		Date.now() / 1000,
		visitors,
		new Set(
			[...byId].filter(([, r]) => r.home === page && r.main).map(([id]) => id),
		),
	).map((group) => ({
		...group,
		cards: group.cards.map((card) => ({
			lines: card.lines.map((line) => {
				const member = byId.get(line.row.id) as Conversation;
				rows.push(member);
				return { ...line, member };
			}),
		})),
	}));
	// A saved panel can outlive inherited membership. Only suppress Hold
	// when a reader on this node actually takes its place.
	const { panels, sides } = workspace.navigation;
	const panel = panels.get(page);
	const open = sides.get(`node/${page}`)?.open;
	const selected = rows.find(
		(r) =>
			(r.bound || r.ready) &&
			(panel ? r.key === panel.key : open === `conversation/${r.number}`),
	)?.key;
	return { page, groups, rows, selected };
}
export type Linked = ReturnType<typeof linked>;
