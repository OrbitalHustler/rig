import { useEffect, useMemo, useState } from "react";
import type { OpenMode } from "../dashboard/contract";
import type { Conversation, Workspace } from "../workspace";
import type { Item, Turn } from "./contract";

export type TransferTalk = (
	id: string,
	request: { kind: "transfers" },
) => Promise<Transfer[] | undefined>;
export type Transfer = {
	id: string;
	from: string;
	to: string;
	origin: string;
	at: number;
	body: string | null;
	kind: string;
	received: string | null;
	item: string | null;
};
export type TransferLink = {
	picked?: boolean;
	report?: boolean;
	reason?: string;
	name: string;
	label: string;
	text?: string;
	follow: (mode?: OpenMode) => void;
};

export function withTransfers(
	turns: Turn[],
	key: string,
	edges: Transfer[],
	rows: Conversation[],
	open: Workspace["openChat"],
	picked?: string,
): Turn[] {
	const people = new Map(rows.map((row) => [row.key, row]));
	const byTurn = new Map<string, Transfer[]>();
	for (const edge of edges) {
		const turn = edge.from === key ? edge.origin : edge.received;
		if (!turn) continue;
		const group = byTurn.get(turn) ?? [];
		group.push(edge);
		byTurn.set(turn, group);
	}
	return turns.map((turn) => {
		const group = byTurn.get(turn.id);
		if (!group || !turn.items.length) return turn;
		const items = [...turn.items];
		for (const e of group) {
			const sent = e.from === key;
			const result = e.id.startsWith("stop:");
			const other = people.get(sent ? e.to : e.from);
			if (!other?.bound) continue;
			const start = e.kind === "Started" || e.kind === "Added";
			const assignment = start
				? edges.find(
						(m) =>
							m.from === key &&
							m.at >= e.at &&
							m.to === e.to &&
							m.id.startsWith("mail:") &&
							m.received,
					)
				: undefined;
			const dest = assignment ?? e;
			const direct = dest.received && !dest.item;
			const link: TransferLink = {
				picked: e.id === picked,
				report: sent && result,
				name:
					other.name ??
					(other.provider === "claude" ? "Claude" : "Codex") +
						" #" +
						other.number,
				label: sent
					? result
						? "Reported to"
						: e.kind
					: result
						? e.kind === "Finished"
							? "Worker finished"
							: `Worker · ${e.kind}`
						: "From",
				text: sent && result ? undefined : (e.body ?? undefined),
				follow: (mode) =>
					open(other.key, mode, {
						transfer: {
							turn: sent ? (dest.received ?? undefined) : e.origin,
							item: sent ? (dest.item ?? (direct ? dest.id : undefined)) : e.id,
							card: sent && dest.item ? dest.id : undefined,
						},
					}),
			};
			if (!sent && e.item) {
				const index = items.findIndex((i) => i.id === e.item);
				const item = items[index];
				if (item?.kind === "message" && item.cards) {
					if (!result)
						link.reason =
							item.cards.messages.find((m) => `mail:${m.requestId}` === e.id)
								?.why ?? undefined;
					items[index] = {
						...item,
						transfers: { ...item.transfers, [e.id]: link },
					};
				}
				continue;
			}
			if (sent && result && !e.received) continue;
			const atMs = e.at;
			const after = items.findIndex((i) => i.atMs !== null && i.atMs > atMs);
			const entry: Item = {
				kind: "message",
				from: "agent",
				id: e.id,
				parts: [],
				atMs,
				transfer: link,
			};
			items.splice(
				(result && sent) || after < 0 ? items.length : after,
				0,
				entry,
			);
		}
		return { ...turn, items };
	});
}

export function useTransfers(
	workspace: Workspace,
	row: Conversation,
	turns: Turn[],
	destination: number | "middle" | undefined,
	findTurn: (turn: string, item?: string) => void,
	history: string,
) {
	const key = row.key;
	const [data, set] = useState<{ key: string; edges: Transfer[] }>();
	const pending = workspace.navigation.transfers;
	const [picked, pick] = useState<string>();
	// Held and companion readers have no destination. Only the requested
	// panel or standalone tab may consume this jump, including after Back.
	const jump = pending.get(key);
	const target = jump?.destination === destination ? jump : undefined;
	const rows = workspace.conversations;
	// A delivery receipt can arrive after the provider history was rendered.
	const request = useMemo(() => ({ key, history, rows }), [key, history, rows]);
	useEffect(() => {
		let live = true;
		void window.pages
			.talk(request.key, { kind: "transfers" })
			.then((edges) => {
				if (live)
					set({ key: request.key, edges: Array.isArray(edges) ? edges : [] });
			})
			.catch(() => {
				if (live) set({ key: request.key, edges: [] });
			});
		return () => {
			live = false;
		};
	}, [request]);
	useEffect(() => {
		if (!target || data?.key !== key || pending.get(key) !== target) return;
		pending.delete(key);
		pick(target.card);
		findTurn(target.turn, target.item);
	}, [data, key, pending, target, findTurn]);
	return useMemo(
		() =>
			data?.key === key
				? withTransfers(
						turns,
						key,
						data.edges,
						rows,
						workspace.openChat.bind(workspace),
						picked,
					)
				: turns,
		[workspace, data, key, turns, rows, picked],
	);
}
