import type { Target } from "./dashboard/contract";
import { indexTree } from "./tree";
import type { Page } from "./workspace";

type Position = {
	anchor: number;
	head: number;
	line: number;
	offset: number;
};
type Panel = { key: string; journal: boolean };
export type PreviewTab = `file:${string}`;
export function isPreview(id: unknown): id is PreviewTab {
	return typeof id === "string" && id.startsWith("file:");
}
export type Tab = PreviewTab | number | `chat:${string}`;
type Destination = Tab | "all" | "dashboard" | "nodes";
type State = {
	tabs: Tab[];
	selected: Destination | null;
	back: Destination[];
	forward: Destination[];
};
type Action =
	| { kind: "visit"; to?: Destination; background?: boolean }
	| { kind: "close"; tab: Tab; fallback?: Tab }
	| { kind: "travel"; direction: Direction }
	| { kind: "prune"; live: Set<number> };

function reduce(state: State, action: Action): State {
	let { tabs, selected, back, forward } = state;
	if (action.kind === "prune") {
		const keep = (id: Destination) =>
			typeof id !== "number" || action.live.has(id);
		back = back.filter(keep);
		forward = forward.filter(keep);
	} else {
		let to: Destination | undefined;
		if (action.kind === "travel") {
			const stack = action.direction === "back" ? back : forward;
			to = stack.at(-1);
			if (to === undefined) return state;
			if (action.direction === "back") {
				back = back.slice(0, -1);
				if (selected !== null) forward = [...forward, selected];
			} else {
				forward = forward.slice(0, -1);
				if (selected !== null) back = [...back, selected];
			}
		} else {
			if (action.kind === "close") {
				tabs = tabs.filter((t) => t !== action.tab);
				if (selected !== action.tab) return { ...state, tabs };
				to = action.fallback ?? "dashboard";
			} else to = action.to;
			if (action.kind === "visit" && action.background) {
				if (to !== undefined && isTab(to) && !tabs.includes(to))
					return { ...state, tabs: [...tabs, to] };
				return state;
			}
			if (to !== selected) {
				if (selected !== null) back = [...back, selected];
				forward = [];
			}
		}
		selected = to ?? null;
		if (to !== undefined && isTab(to) && !tabs.includes(to))
			tabs = [...tabs, to];
	}
	while (back.length && back.at(-1) === selected) back = back.slice(0, -1);
	while (forward.length && forward.at(-1) === selected)
		forward = forward.slice(0, -1);
	return { tabs, selected, back, forward };
}
function isTab(id: Destination): id is Tab {
	return typeof id === "number" || isPreview(id) || id.startsWith("chat:");
}
type Resume = {
	all?: boolean;
	global?: Panel;
	positions: Record<number, Position & { hash: string }>;
	panels: Record<number, Panel>;
	tree: number;
	focus?: string;
};
async function fingerprint(body: string) {
	const bytes = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(body),
	);
	return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
type Side = { open?: string; extra: { target: Target; source: Target }[] };
export type Layout = {
	reading?: [string, import("./conversation/Conversation").ReadingPlace][];
	second?: { currentSpace: string; views: Layout[] };
	recent?: [number, number][];
	history?: Pick<State, "back" | "forward">;
	choice?: import("./frame/spaces").Choice;
	sides?: [string, Side][];
	spaces?: { choice: import("./frame/spaces").Choice; view: Layout }[];
	currentSpace?: string;
	names?: [Tab, string][];
	resume?: Resume;
	journals?: string[];
	rail?: import("./frame/Rail").Sizing;
	tabs: Tab[];
	selected: Destination | null;
	collapsed: number[];
};
export type Direction = "back" | "forward";

export class Navigation {
	// Hidden slots retain their position across deletion, restart and undo.
	private state: State = {
		tabs: [],
		selected: null,
		back: [],
		forward: [],
	};
	private strip: {
		recent: Map<number, number>;
		names: Map<Tab, string>;
		closed?: { tab: Tab; index: number; name?: string };
	} = { names: new Map(), recent: new Map() };
	get recent() {
		return this.strip.recent;
	}
	private peer?: Navigation;
	get names() {
		return this.strip.names;
	}
	get closed() {
		return this.strip.closed;
	}
	set closed(value) {
		this.strip.closed = value;
	}
	pair(peer?: Navigation) {
		this.peer = peer;
		if (!peer) return;
		peer.peer = this;
		peer.strip = this.strip;
		peer.state.tabs = this.state.tabs;
	}
	place = { tree: 0 } as { tree: number; focus?: string };
	readonly rail: import("./frame/Rail").Sizing = { folded: [4], folders: true };
	readonly collapsed = new Set<number>();
	get selected() {
		return this.state.selected;
	}
	get nodes() {
		return this.selected === "nodes";
	}
	get previews() {
		return this.state.tabs.filter(isPreview);
	}
	get visible() {
		const live = new Set(this.pages().map((p) => p.id));
		return this.state.tabs.filter((t) => typeof t !== "number" || live.has(t));
	}
	constructor(private pages: () => Page[]) {}
	get dashboard() {
		return this.selected === "dashboard";
	}
	get preview() {
		return isPreview(this.selected) ? this.selected : undefined;
	}
	get middle() {
		return typeof this.selected === "string" &&
			this.selected.startsWith("chat:")
			? this.selected.slice(5)
			: undefined;
	}
	// Expanding a panel changes only its width. Keep the page and
	// its reader mounted until a different destination is selected.
	get behindChat() {
		const id = this.state.back.at(-1);
		return this.middle &&
			typeof id === "number" &&
			this.panels.get(id)?.key === this.middle
			? this.pages().find((page) => page.id === id)
			: undefined;
	}
	get all() {
		return this.selected === "all" || !!this.middle;
	}
	get active() {
		return this.pages().find((page) => page.id === this.selected);
	}
	get tabs() {
		const byId = new Map(this.pages().map((page) => [page.id, page]));
		return this.state.tabs
			.map((id) => (typeof id === "number" ? byId.get(id) : undefined))
			.filter((page) => page !== undefined);
	}
	get layout(): Layout {
		return {
			// Never start executable previews from a restored layout.
			tabs: this.state.tabs.filter((id) => !isPreview(id)),
			selected: this.preview
				? (this.state.back.findLast((id) => !isPreview(id)) ?? "dashboard")
				: this.selected,
			collapsed: [...this.collapsed],
		};
	}
	readonly reading = new Map<
		string,
		import("./conversation/Conversation").ReadingPlace
	>();
	readonly transfers = new Map<
		string,
		{
			destination: number | "middle";
			turn: string;
			item?: string;
			card?: string;
		}
	>();
	readonly journals = new Set<string>();
	readonly positions = new Map<number, Position & { body: string }>();
	readonly sides = new Map<string, Side>();
	readonly panels = new Map<number | null, Panel>();
	initial?: { tree?: number; focus?: string };
	private focusOnReturn?: { destination: Destination; focus: string };
	async snapshot(view: Pick<Resume, "tree" | "focus">): Promise<Layout> {
		const resume: Resume = {
			positions: {},
			panels: {},
			all: this.all || undefined,
			global: this.panels.get(null),
			...view,
		};
		for (const { id, body } of this.tabs) {
			const panel = this.panels.get(id);
			if (panel) resume.panels[id] = panel;
			const saved = this.positions.get(id);
			if (saved && saved.body === body) {
				const { body, ...position } = saved;
				resume.positions[id] = { ...position, hash: await fingerprint(body) };
			}
		}
		return {
			...this.layout,
			history: this.peer
				? {
						back: this.state.back.filter((id) => !isPreview(id)),
						forward: this.state.forward.filter((id) => !isPreview(id)),
					}
				: undefined,
			resume,
			reading: [...this.reading],
			journals: [...this.journals],
			rail: this.rail,
			recent: [...this.recent],
			names: [...this.names].filter(([id]) => !isPreview(id)),
			sides: [...this.sides],
		};
	}
	async load(layout: Layout | null, restore = false) {
		this.state.selected = "dashboard";
		if (!layout) return;
		for (const [id, place] of layout.reading ?? []) this.reading.set(id, place);
		Object.assign(this.rail, layout.rail);
		if (!layout.recent) {
			// Workspaces moved down one slot when Recent nodes joined the rail.
			const shift = (i: number) => (i === 3 ? 4 : i);
			const rail = this.rail;
			rail.folded = (rail.folded ?? []).map(shift);
			if (!layout.rail?.folders && !rail.folded.includes(4))
				rail.folded.push(4);
			if (rail.full !== undefined) rail.full = shift(rail.full);
			if (rail.sizes) {
				const sizes = rail.sizes.slice();
				const nodes = sizes.length >= 3 ? 2 : 1;
				sizes[nodes] /= 2;
				sizes.splice(nodes, 0, sizes[nodes]);
				rail.sizes = sizes;
			}
		} else this.strip.recent = new Map(layout.recent);
		if (restore && layout.history) {
			Object.assign(this.state, layout.history);
		}
		for (const [k, v] of layout.sides ?? []) this.sides.set(k, v);
		for (const [id, name] of layout.names ?? []) this.names.set(id, name);
		if (
			restore &&
			layout.selected &&
			(typeof layout.selected !== "number" ||
				this.pages().some((p) => p.id === layout.selected))
		)
			this.state.selected = layout.selected;
		if (restore && layout.history) this.prune();
		for (const id of layout.journals ?? []) this.journals.add(id);
		this.state.tabs = [...new Set(layout.tabs)];
		for (const id of layout.collapsed) this.collapsed.add(id);
		const resume = layout.resume;
		if (!resume) return;
		if (resume.global) this.panels.set(null, resume.global);
		this.place = { tree: resume.tree, focus: resume.focus };
		this.initial = { tree: resume.tree };
		const destination =
			resume.all && !layout.selected ? "all" : layout.selected;
		if (restore && destination === this.selected) this.initial = this.place;
		else if (destination && resume.focus)
			this.focusOnReturn = { destination, focus: resume.focus };
		for (const { id, body } of this.tabs) {
			const panel = resume.panels[id];
			if (panel) this.panels.set(id, panel);
			const position = resume.positions[id];
			if (position && (await fingerprint(body)) === position.hash)
				this.positions.set(id, { ...position, body });
		}
	}
	reveal(id: number) {
		for (const parent of indexTree(this.pages(), this.collapsed).ancestors(id))
			this.collapsed.delete(parent);
	}
	private send(action: Action) {
		const previous = this.selected;
		this.state = reduce(this.state, action);
		if (action.kind === "close" && typeof action.tab === "number")
			this.recent.delete(action.tab);
		if (
			typeof this.selected === "number" &&
			(previous !== this.selected ||
				(action.kind === "visit" && !action.background))
		) {
			this.recent.delete(this.selected);
			this.recent.set(this.selected, Date.now());
		}
		if (this.peer) {
			if (action.kind === "close")
				this.peer.state = reduce(this.peer.state, action);
			this.peer.state.tabs = this.state.tabs;
		}
		if (this.closed && this.state.tabs.includes(this.closed.tab)) {
			if (this.closed.name) this.names.set(this.closed.tab, this.closed.name);
			this.closed = undefined;
		}
		const id = this.selected;
		if (
			action.kind === "prune" ||
			(action.kind === "visit" && action.background)
		)
			return;
		if (this.focusOnReturn && this.focusOnReturn.destination === id) {
			this.initial = { focus: this.focusOnReturn.focus };
			this.focusOnReturn = undefined;
		}
		if (typeof id === "number") this.reveal(id);
	}
	// A background chat tab holds the exact chat until activation, even if
	// another chat at the same Home is open. Resolve it without a Back loop.
	followHome(home: number) {
		const chat = this.middle;
		if (!chat) return;
		const state = this.state;
		const tabs = state.tabs;
		const i = tabs.indexOf(`chat:${chat}`);
		if (i !== -1) tabs.splice(i, 1, ...(tabs.includes(home) ? [] : [home]));
		state.selected = home;
		const jump = this.transfers.get(chat);
		if (jump) jump.destination = home;
		const side = this.sides.get(`node/${home}`);
		if (side) side.open = undefined;
		this.panels.set(home, { key: chat, journal: this.journals.has(chat) });
		this.visit(home);
	}
	open(id: Tab) {
		this.send({ kind: "visit", to: id, background: true });
	}
	visit(to?: Destination) {
		this.send({ kind: "visit", to });
	}

	undoClose() {
		const slot = this.closed;
		if (!slot) return;
		this.closed = undefined;
		this.state.tabs.splice(slot.index, 0, slot.tab);
		if (slot.name) this.names.set(slot.tab, slot.name);
	}
	close(tab: Tab) {
		const tabs = this.visible;
		const i = tabs.indexOf(tab);
		if (i < 0) return;
		this.closed = {
			tab,
			index: this.state.tabs.indexOf(tab),
			name: this.names.get(tab),
		};
		this.names.delete(tab);
		if (typeof tab === "string" && tab.startsWith("chat:"))
			this.transfers.delete(tab.slice(5));
		this.send({ kind: "close", tab, fallback: tabs[i + 1] ?? tabs[i - 1] });
	}
	get back() {
		return this.state.back.length > 0;
	}
	get forward() {
		return this.state.forward.length > 0;
	}
	travel(direction: Direction) {
		this.send({ kind: "travel", direction });
	}
	prune() {
		this.send({ kind: "prune", live: new Set(this.pages().map((p) => p.id)) });
	}
}
