import type {
	Conversation,
	DashboardSnapshot,
	NodeRef,
} from "../dashboard/contract";
import { attention, reasonText } from "../dashboard/groups";
import type { Workspace } from "../workspace";
import type { Membership } from "./spaces";

type State =
	| "Working"
	| "Needs you"
	| "Interrupted"
	| "Done"
	| "Finished"
	| "Asleep"
	| "Idle";
export type Chat = {
	id: string;
	key?: string;
	name: string;
	main: boolean;
	path: NodeRef[];
	pilot?: string;
	workers: Chat[];
	state: State;
	reason: string;
	at: number | null;
};
export type Branch = NodeRef & { main?: Chat; children: (Branch | Chat)[] };
function status(row: Conversation, personal: boolean): State {
	if (row.section === "Interrupted" || row.activity === "Interrupted")
		return "Interrupted";
	// A normal reply is Your turn on the dashboard, but isn't a request.
	if (
		personal ||
		row.questions ||
		row.activity === "Waiting" ||
		(attention(row) && row.reason !== "Finished")
	)
		return "Needs you";
	return row.activity;
}
export function conversationList(
	scope: Membership,
	members: Workspace["conversations"],
	snapshot: DashboardSnapshot | null | undefined,
	now: number,
) {
	const known = new Map(
		members.filter((m) => m.number !== null).map((m) => [String(m.number), m]),
	);
	const requests = new Set([
		...scope.messages.map((m) => m.sender),
		...scope.pilotChanges.map((c) => c.worker.id),
	]);
	const states = new Map(snapshot?.rows.map((r) => [r.id, r]));
	const ids = new Set(states.keys());
	const cutoff = now - 3 * 3600;
	for (const [id, at] of Object.entries(snapshot?.settled ?? {})) {
		const m = known.get(id);
		if (at != null && at >= cutoff && m && scope.members.has(m.key))
			ids.add(id);
	}
	const chats = new Map<string, Chat>();
	for (const id of ids) {
		const row = states.get(id),
			m = known.get(id);
		const state = row ? status(row, requests.has(id)) : "Done";
		const at =
			state === "Done"
				? (snapshot?.settled?.[id] ?? null)
				: (row?.since ?? null);
		if (state === "Done" && (at === null || at < cutoff)) continue;
		const home = m?.home ? String(m.home) : undefined;
		const node =
			home && scope.ids.has(home)
				? home
				: (row?.nodes
						.map((p) => p.at(-1)?.id)
						.find((n) => n && scope.ids.has(n)) ??
					m?.nodes.map(String).find((n) => scope.ids.has(n)));
		const path = node
			? scope.path(node).filter((n) => scope.ids.has(n.id))
			: [];
		const main = !!m?.main && home === node && !!home;
		const name =
			(main && path.at(-1)?.name) || row?.name || m?.name || `#${id}`;
		chats.set(id, {
			id,
			key: m?.bound ? m.key : undefined,
			name,
			main,
			path,
			pilot: row?.pilot,
			workers: [],
			state,
			at,
			reason: row ? reasonText(row) : "Done",
		});
	}
	const needs: Chat[] = [],
		done: Chat[] = [],
		other: (Branch | Chat)[] = [];
	let activeCount = 0;
	const branches = new Map<string, Branch>();
	const urgent = (c: Chat) =>
		c.state === "Needs you" || c.state === "Interrupted";
	const ordered = [...chats.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
	// Insert paths newest first. The first conversation in a subtree fixes its sibling rank.
	for (const chat of ordered) {
		if (urgent(chat)) {
			needs.push(chat);
			continue;
		}
		if (chat.state === "Done") {
			done.push(chat);
			continue;
		}
		let parent = chat.pilot && chats.get(chat.pilot);
		if (parent && parent.state !== "Done" && !chat.main) {
			while (parent.pilot && !urgent(parent) && !parent.main) {
				const next = chats.get(parent.pilot);
				if (!next || next.state === "Done") break;
				parent = next;
			}
			parent.workers.push(chat);
			continue;
		}
		if (
			chat.state === "Finished" &&
			states.get(chat.id)?.section === "Member" &&
			!chat.main
		)
			continue;
		activeCount++;
		let list = other;
		for (const n of chat.path) {
			let branch = branches.get(n.id);
			if (!branch) {
				branch = { ...n, children: [] };
				branches.set(n.id, branch);
				list.push(branch);
			}
			list = branch.children;
		}
		const home = chat.path.at(-1);
		if (home && chat.main) {
			const branch = branches.get(home.id);
			if (branch) branch.main = chat;
		} else list.push(chat);
	}
	const elsewhere = new Map<string, Chat>();
	for (const c of [...needs, ...done])
		if (c.main) elsewhere.set(c.path.at(-1)?.id ?? "", c);
	return {
		needs,
		other,
		done,
		elsewhere,
		chats,
		activeCount,
		count: needs.length + done.length + activeCount,
	};
}
