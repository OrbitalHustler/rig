import { useEffect, useRef, useSyncExternalStore } from "react";
import { watch } from "../dashboard/see";
import type { Part, Turn } from "./contract";
import type * as Saved from "./generated";

export type User = {
	turn: string;
	item: string;
	client: string | null;
	texts: string[];
	cards?: import("../writing/generated").Cards;
	provisional?: boolean;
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

// Both documents read through the primary's bridge. Keep one cursor chain
// and one live join until the last visible reader leaves.
type Log = {
	read: number;
	page?: Page;
	error: boolean;
	partial?: PartialMessage;
};
export function historyReader(id: string) {
	// Only the outcome of a fresh head read can answer a Journal jump.
	let requested = 0;
	let value: Log = { read: 0, error: false };
	let joined: string | null = null;
	let refresh: (() => void) | undefined, earlier: (() => void) | undefined;
	const listeners = new Set<() => void>();
	function publish(update: Partial<Log>) {
		value = { ...value, ...update };
		for (const changed of listeners) changed();
	}
	let stop: (() => void) | undefined;
	let viewers = 0;
	function start() {
		// Never reuse a continuation from a previous connection. Recover
		// to the oldest retained message before publishing on reopen.
		let saved: Page | undefined;
		let reading = 0;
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
			publish({ partial: undefined });
			if (!turn) return;
			if (joined === turn) return sample();
			joined = turn;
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
				const previous = value.partial;
				publish({
					partial: {
						turn,
						item: event.item,
						text:
							(previous?.item === event.item ? previous.text : "") +
							event.delta,
					},
				});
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
			if (prepend && saved?.before && reading === requested) {
				prepend = false;
				return merge(await read(saved.before), saved);
			}
			reading = requested;
			let latest = await read(null);
			const old = value.page;
			if (!old) return latest;
			// A delayed Act receipt can change the attribution of an older
			// item without changing the Codex transcript revision.
			const overlap =
				saved &&
				saved.revision === latest.revision &&
				!saved.users.some((u) => u.provisional);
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
				if (!next) return publish({ read: reading, error: true });
				saved = next;
				// A Journal jump and Load earlier can share a single refresh.
				// After the fresh head, honour the other window's queued page.
				if (!next.before) prepend = false;
				if (prepend) void reader.refresh();
				const p = value.partial;
				const complete =
					p &&
					next.turns.some(
						(t) => t.id === p.turn && t.items.some((i) => i.id === p.item),
					);
				publish({
					read: reading,
					error: false,
					page: next,
					partial: complete ? undefined : p,
				});
				follow(next.running);
			},
		);
		refresh = reader.refresh;
		earlier = () => {
			prepend = true;
			void reader.refresh();
		};
		return () => {
			closed = true;
			reader.stop();
			off();
			leave();
			refresh = earlier = undefined;
		};
	}
	return {
		snapshot: () => value,
		subscribe(fn: () => void) {
			listeners.add(fn);

			return () => {
				listeners.delete(fn);
				if (!listeners.size) {
					// The same chat can move between panes in one React commit.
					// Drop its transcript, keeping the reader identity with the draft.
					value = { read: 0, error: false };
					joined = null;
				}
			};
		},
		view() {
			if (++viewers === 1) stop = start();
			return () => {
				if (!--viewers) {
					stop?.();
					stop = undefined;
				}
			};
		},
		refresh() {
			const request = ++requested;
			refresh?.();
			return request;
		},
		earlier: () => earlier?.(),
	};
}

export function useLog(
	reader: ReturnType<typeof historyReader>,
	visible: boolean,
	version: string,
) {
	const log = useSyncExternalStore(reader.subscribe, reader.snapshot);
	useEffect(() => (visible ? reader.view() : undefined), [reader, visible]);
	const last = useRef(version);
	useEffect(() => {
		if (visible && last.current !== version) reader.refresh();
		last.current = version;
	}, [version, reader, visible]);
	return { ...log, earlier: log.page?.before ? reader.earlier : undefined };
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
			return {
				...item,
				source: u?.source,
				cards: u?.cards,
				provisional: u?.provisional,
			};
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
