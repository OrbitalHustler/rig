import { LRUCache } from "lru-cache";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { watch } from "../dashboard/see";
import type { ReadingPlace } from "./Conversation";
import type { Part, Turn } from "./contract";
import type * as Saved from "./generated";

export type User = {
	turn: string;
	item: string;
	client: string | null;
	texts: string[];
	cards?: import("../writing/generated").Cards;
	pending?: boolean;
	provisional?: boolean;
	source?: "Window" | "Command" | "Wake";
};
type Page = {
	stream?: string | null;
	turns: Saved.Turn[];
	users: User[];
	before: string | null;
	item?: string | null;
	more?: boolean;
	reset?: boolean;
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
		request: { kind: "receipts"; clients: string[] },
	): Promise<User[] | undefined>;
	talk(
		id: string,
		request: {
			kind: "page";
			before: string | null;
			after?: string;
			around?: string;
			item?: string | null;
			open?: string[];
		},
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

// The boundary turn can span many pages. Replacing an existing map value
// updates unfinished work in place without changing its position.
function merge(older: Page, newer: Page): Page {
	const turns = new Map(older.turns.map((t) => [t.id, t]));
	for (const t of newer.turns) {
		const old = turns.get(t.id);
		if (!old) {
			turns.set(t.id, t);
			continue;
		}
		if (!t.items.length) continue;
		const items = new Map(old.items.map((i) => [i.id, i]));
		for (const item of t.items) items.set(item.id, item);
		turns.set(t.id, { id: t.id, items: [...items.values()] });
	}
	const users = new Map<string, User>();
	for (const u of [...older.users, ...newer.users])
		users.set(JSON.stringify([u.turn, u.item]), u);
	return {
		...newer,
		before: older.before,
		item: older.item,
		turns: [...turns.values()],
		users: [...users.values()],
	};
}

// Only rendered history is retained. Live subscriptions and raw provider
// output never enter the inactive readers' budget.
const recent = new LRUCache<() => void, Page>({
	maxSize: 64 * 1024 * 1024,
	sizeCalculation: (page) =>
		new TextEncoder().encode(JSON.stringify(page)).length,
	dispose: (_page, drop, reason) => {
		if (reason === "evict") drop();
	},
});

type Places = Map<string, ReadingPlace>;
type Direction = "earlier" | "later" | "latest";
type Log = {
	pending?: Direction;
	failed?: Partial<Record<Direction, boolean>>;
	head?: number;
	read: number;
	page?: Page;
	error: boolean;
	partial?: PartialMessage;
};
type Viewer = { news: (event?: News, turn?: string) => void };

// One live connection per chat, independent reading ranges per window and space.
export function historyReader(id: string) {
	const views = new WeakMap<Places, ReturnType<typeof range>>();
	const active = new Set<Viewer>();
	let joined: string | null = null;
	let view = "",
		attempted: string | null = null,
		timer: number | undefined,
		off: (() => void) | undefined;
	function broadcast(event?: News) {
		for (const viewer of active) viewer.news(event, attempted ?? undefined);
	}
	function sample() {
		clearInterval(timer);
		timer = window.setInterval(() => broadcast(), 1000);
	}
	function leave() {
		clearInterval(timer);
		if (view) void window.pages.talk(id, { kind: "follow", view, turn: null });
		view = "";
		attempted = null;
	}
	function follow(turn: string | null) {
		if (turn === attempted) return;
		leave();
		if (!turn) return;
		attempted = turn;
		if (joined === turn) return sample();
		joined = turn;
		const key = crypto.randomUUID();
		view = key;
		void window.pages.talk(id, { kind: "follow", turn, view }).then((ok) => {
			if (view !== key) return;
			if (!ok) sample();
			else broadcast();
		});
	}
	function subscribe(viewer: Viewer) {
		active.add(viewer);
		off ??= window.pages.onTalk((event) => {
			if (!attempted || event.view !== view) return;
			if ("end" in event) {
				view = "";
				sample();
			}
			broadcast(event);
		});
		return () => {
			active.delete(viewer);
			if (!active.size) {
				off?.();
				off = undefined;
				leave();
			}
		};
	}
	return (places: Places, number: string) => {
		let reader = views.get(places);
		if (!reader) {
			reader = range(id, () => places.get(number), subscribe, follow);
			views.set(places, reader);
		}
		return reader;
	};
}

function range(
	id: string,
	place: () => ReadingPlace | undefined,
	subscribe: (v: Viewer) => () => void,
	follow: (turn: string | null) => void,
) {
	let requested = 0;
	let destination: { turn: string; item?: string } | undefined;
	let value: Log = { read: 0, error: false };
	const drop = () => {
		value = { read: 0, error: false };
	};
	const listeners = new Set<() => void>();
	function publish(update: Partial<Log>) {
		value = { ...value, ...update };
		for (const changed of listeners) changed();
	}
	let stop: (() => void) | undefined, refresh: (() => void) | undefined;
	let viewers = 0;

	let direction: Direction | undefined;
	function start() {
		let closed = false,
			catchingUp = false,
			reading = value.read;
		let action: Direction | undefined;
		async function load(): Promise<Page> {
			const page = await readPage();
			// Attribution can arrive after the turn is off screen. Only Core's local
			// receipt changed. Never ask Codex for the same finished text again.
			const clients = page.users.flatMap((u) =>
				u.pending && u.client ? [u.client] : [],
			);
			if (!clients.length) return page;
			const updates = await window.pages.talk(id, {
				kind: "receipts",
				clients,
			});
			if (!updates) throw Error("Receipts unavailable");
			return {
				...page,
				users: page.users.map(
					(u) =>
						updates.find(
							(v) =>
								v.client === u.client &&
								v.turn === u.turn &&
								v.item === u.item &&
								u.texts.length === 1 &&
								v.texts[0] === u.texts[0],
						) ?? u,
				),
			};
		}
		async function readPage(): Promise<Page> {
			action = direction;
			direction = undefined;
			const old = value.page;
			// A Journal link can point thousands of items beyond the mounted range.
			// Read the same bounded window used to restore a saved position.
			if (!action && destination) {
				const { turn, item } = destination;
				destination = undefined;
				if (
					old?.more ||
					!old?.turns.some(
						(t) =>
							t.id === turn && (!item || t.items.some((i) => i.id === item)),
					)
				) {
					reading = requested;
					catchingUp = false;
					const next = await window.pages.talk(id, {
						kind: "page",
						before: null,
						around: turn,
						item,
					});
					if (!next || closed) throw Error("Unavailable");
					return { ...next, reset: true };
				}
			}
			const last = old?.turns.at(-1);
			const back = action === "earlier" && old?.before;
			if (!back) reading = requested;
			const fresh =
				action === "latest" || (!action && old?.more && requested > value.read);
			const saved = !old && !fresh && place();
			const [around, item] = saved ? JSON.parse(saved.entry) : [];
			catchingUp =
				!!last && !back && (!old?.more || catchingUp) && !fresh && !place();
			const open = last?.items
				.filter((i) => i.kind === "step" && i.state === "running")
				.map((i) => i.id);
			if (old?.more && !action && !fresh && !catchingUp) return old;
			const next = await window.pages.talk(
				id,
				back
					? { kind: "page", before: back, item: old.item }
					: fresh
						? { kind: "page", before: null }
						: around
							? { kind: "page", before: null, around, item }
							: {
									kind: "page",
									before: null,
									after: last?.id,
									item: last?.items.findLast((i) => !!i.id)?.id,
									open,
								},
			);
			if (!next || closed) throw Error("Unavailable");
			if (fresh || next.reset) return { ...next, reset: true };
			if (!old || !last) return next;
			return back ? merge(next, old) : merge(old, next);
		}
		const reader = watch<Page>(
			() => () => {},
			load,
			(next) => {
				if (!next) {
					if (action && action !== "latest")
						return publish({
							pending: direction,
							failed: { ...value.failed, [action]: true },
						});
					return publish({ pending: direction, read: reading, error: true });
				}
				const p = value.partial;
				const complete =
					p &&
					(!next.running ||
						p.turn !== next.running ||
						next.turns.some(
							(t) => t.id === p.turn && t.items.some((i) => i.id === p.item),
						));
				publish({
					read: reading,
					pending: direction,
					failed: next.reset ? undefined : value.failed,
					head: next.reset ? (value.head ?? 0) + 1 : value.head,
					error: false,
					page: next.reset ? { ...next, reset: false } : next,
					partial: complete ? undefined : p,
				});
				if (!next.more) follow(next.running);
				else if (catchingUp && !direction) void reader.refresh();
			},
		);
		refresh = reader.refresh;
		const off = subscribe({
			news(event, turn) {
				if (value.page?.more) return;
				if (event && "delta" in event && turn) {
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
				} else void reader.refresh();
			},
		});
		return () => {
			closed = true;
			reader.stop();
			off();
			refresh = undefined;
			destination = undefined;
			direction = undefined;
			if (value.pending) publish({ pending: undefined });
		};
	}
	function move(action: Direction) {
		if (!refresh || (value.pending && action !== "latest")) return;
		direction = action;
		publish({ pending: action, failed: { ...value.failed, [action]: false } });
		refresh();
	}
	return {
		snapshot: () => value,
		subscribe(fn: () => void) {
			recent.delete(drop);
			listeners.add(fn);
			return () => {
				listeners.delete(fn);
				if (!listeners.size) {
					value = { ...value, partial: undefined };
					if (value.page && !recent.set(drop, value.page).has(drop)) drop();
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
		refresh(target?: { turn: string; item?: string }) {
			destination = target;
			if (target) direction = undefined;
			const request = ++requested;
			refresh?.();
			return request;
		},
		news() {
			refresh?.();
		},
		earlier: () => move("earlier"),
		later: () => move("later"),
		latest: () => move("latest"),
	};
}

export function useLog(
	reader: ReturnType<typeof range>,
	visible: boolean,
	version: string,
) {
	const log = useSyncExternalStore(reader.subscribe, reader.snapshot);
	useEffect(() => (visible ? reader.view() : undefined), [reader, visible]);
	const last = useRef(version);
	useEffect(() => {
		if (visible && last.current !== version) reader.news();
		last.current = version;
	}, [version, reader, visible]);
	return {
		...log,
		later: log.page?.more ? reader.later : undefined,
		latest: reader.latest,
		earlier: log.page?.before ? reader.earlier : undefined,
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
		if (page.stream && t === page.turns.at(-1)) {
			items.push({
				kind: "message",
				id: `stream-${t.id}`,
				atMs: null,
				from: "agent",
				parts: [{ kind: "text", text: page.stream }],
				writing: true,
			});
		}
		// Claude emits text before it assigns a message UUID. It returns whole
		// turns, so the position stays stable when the saved item replaces it.
		if (page.stream !== undefined) {
			items.forEach((item, i) => {
				if (item.kind === "message" && item.from === "agent")
					items[i] = { ...item, presentationKey: `agent-${i}` };
			});
		}
		return { id: t.id, items };
	});
}
