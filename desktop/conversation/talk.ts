import { useEffect, useRef, useState } from "react";
import { watch } from "../dashboard/see";
import type { Part, Turn } from "./contract";
import type * as Saved from "./generated";

type User = {
	turn: string;
	item: string;
	client: string | null;
	texts: string[];
	source?: "Window" | "Command" | "Wake";
};
type Page = {
	turns: Saved.Turn[];
	users: User[];
	before: string | null;
	revision: string | null;
	running: string | null;
};
type News = { view: string } & (
	| { item: string; delta: string }
	| { refresh: true }
	| { end: true }
);
export interface Bridge {
	talk(
		id: string,
		request: { kind: "page"; before: string | null },
	): Promise<Page | undefined>;
	talk(
		id: string,
		request: { kind: "follow"; turn: string | null; view: string },
	): Promise<boolean | undefined>;
	talk(
		id: string,
		request: { kind: "detail"; turn: string; item: string },
	): Promise<Part[] | undefined>;
	onTalk(listen: (event: News) => void): () => void;
}
type PartialMessage = { turn: string; item: string; text: string };

function merge(older: Page, newer: Page): Page {
	const first = newer.turns[0]?.id;
	const index = older.turns.findIndex((t) => t.id === first);
	const keep = index < 0 ? older.turns : older.turns.slice(0, index);
	const ids = new Set(keep.map((t) => t.id));
	if (
		older.revision !== newer.revision ||
		newer.turns.some((t) => ids.has(t.id))
	)
		throw Error("History changed");
	return {
		...newer,
		before: older.before,
		turns: [...keep, ...newer.turns],
		users: [...older.users.filter((u) => ids.has(u.turn)), ...newer.users],
	};
}

// One serialized reader per visible Chat. Catch up to an overlap before publishing.
// An earlier cursor belongs to this Core connection and its provider revision.
export function useLog(id: string, visible: boolean, version: string) {
	const [page, show] = useState<Page>();
	const retained = useRef<Page>(undefined);
	const joined = useRef<string | null>(null);
	const [error, fail] = useState(false);
	const [partial, write] = useState<PartialMessage>();
	const refresh = useRef<() => void>(undefined);
	const earlier = useRef<() => void>(undefined);
	useEffect(() => {
		if (!visible) return;
		// Never reuse a continuation from a previous connection. Recover
		// to the oldest retained message before publishing on reopen.
		let saved: Page | undefined;
		let closed = false,
			prepend = false;
		let view = "",
			attempted: string | null = null;
		let timer: number | undefined;
		function sample() {
			clearInterval(timer);
			timer = window.setInterval(() => reader.refresh(), 1000);
		}
		function leave() {
			clearInterval(timer);
			if (view)
				void window.pages.talk(id, { kind: "follow", view, turn: null });
			view = "";
		}
		function follow(turn: string | null) {
			if (turn === attempted) return;
			leave();
			attempted = turn;
			write(undefined);
			if (!turn) return;
			if (joined.current === turn) return sample();
			joined.current = turn;
			const key = crypto.randomUUID();
			view = key;
			void window.pages.talk(id, { kind: "follow", turn, view }).then((ok) => {
				if (view !== key) return;
				if (!ok) sample();
				else void reader.refresh();
			});
		}
		const off = window.pages.onTalk((event) => {
			if (view !== event.view || !attempted) return;
			const turn = attempted;
			if ("delta" in event) {
				write((previous) => ({
					turn,
					item: event.item,
					text:
						(previous?.item === event.item ? previous.text : "") + event.delta,
				}));
			} else {
				if ("end" in event) {
					view = "";
					sample();
				}
				void reader.refresh();
			}
		});
		async function read(before: string | null) {
			const next = await window.pages.talk(id, { kind: "page", before });
			if (!next || closed) throw Error("Unavailable");
			return next;
		}
		async function load(): Promise<Page> {
			if (prepend && saved?.before) {
				prepend = false;
				return merge(await read(saved.before), saved);
			}
			let latest = await read(null);
			const old = retained.current;
			if (!old) return latest;
			const overlap = saved && saved.revision === latest.revision;
			const ids = new Set(old.turns.map((t) => t.id));
			const seen = new Set<string>();
			while (latest.before) {
				if (overlap && ids.has(latest.before)) return merge(old, latest);
				if (
					!overlap &&
					latest.turns.length >= old.turns.length &&
					(!old.turns.length ||
						latest.turns.some((t) => t.id === old.turns[0].id))
				)
					break;
				if (seen.has(latest.before)) throw Error("Repeated page");
				seen.add(latest.before);
				latest = merge(await read(latest.before), latest);
			}
			return latest;
		}
		const reader = watch<Page>(
			() => () => {},
			load,
			(next) => {
				fail(!next);
				if (!next) return;
				saved = retained.current = next;
				show(next);
				follow(next.running);
				write((p) =>
					p &&
					next.turns.some(
						(t) => t.id === p.turn && t.items.some((i) => i.id === p.item),
					)
						? undefined
						: p,
				);
			},
		);
		refresh.current = reader.refresh;
		earlier.current = () => {
			prepend = true;
			void reader.refresh();
		};
		return () => {
			closed = true;
			reader.stop();
			off();
			leave();
			refresh.current = undefined;
			earlier.current = undefined;
		};
	}, [id, visible]);
	const last = useRef(version);
	useEffect(() => {
		if (last.current !== version) refresh.current?.();
		last.current = version;
	}, [version]);
	return {
		page,
		error,
		partial,
		earlier: page?.before ? () => earlier.current?.() : undefined,
	};
}

export function project(
	page: Page | undefined,
	partial: PartialMessage | undefined,
): Turn[] {
	if (!page) return [];
	const byTurn = new Map<string, User[]>();
	for (const u of page.users) {
		const list = byTurn.get(u.turn) ?? [];
		list.push(u);
		byTurn.set(u.turn, list);
	}
	return page.turns.map((t) => {
		const users = byTurn.get(t.id) ?? [];
		const items: Turn["items"] = t.items.map((item) => {
			if (item.kind !== "message" || item.from !== "user") return item;
			const u = users.find((u) => u.item === item.id);
			return { ...item, source: u?.source };
		});
		if (
			partial?.turn === t.id &&
			page.running === t.id &&
			!items.some((i) => i.id === partial.item)
		) {
			items.push({
				kind: "message",
				id: partial.item,
				atMs: null,
				from: "agent",
				parts: [{ kind: "text", text: partial.text }],
				writing: true,
			});
		}
		return { id: t.id, items };
	});
}
