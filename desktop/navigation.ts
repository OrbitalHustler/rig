import { indexTree } from "./tree";
import type { Page } from "./workspace";

type Position = {
	anchor: number;
	head: number;
	line: number;
	offset: number;
};
type Panel = { key: string; journal: boolean };
type Destination = number | "all" | "dashboard";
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
export type Layout = {
	resume?: Resume;
	tabs: number[];
	selected: number | null;
	collapsed: number[];
};
export type Direction = "back" | "forward";

export class Navigation {
	// Hidden slots retain their position across deletion, restart and undo.
	private slots: number[] = [];
	private selected: Destination | null = null;
	readonly collapsed = new Set<number>();
	private history: { back: Destination[]; forward: Destination[] } = {
		back: [],
		forward: [],
	};
	constructor(private pages: () => Page[]) {}
	get dashboard() {
		return this.selected === "dashboard";
	}
	get all() {
		return this.selected === "all";
	}
	get active() {
		return this.pages().find((page) => page.id === this.selected);
	}
	get tabs() {
		const byId = new Map(this.pages().map((page) => [page.id, page]));
		return this.slots
			.map((id) => byId.get(id))
			.filter((page) => page !== undefined);
	}
	get layout(): Layout {
		return {
			tabs: this.slots,
			selected: typeof this.selected === "number" ? this.selected : null,
			collapsed: [...this.collapsed],
		};
	}
	readonly positions = new Map<number, Position & { body: string }>();
	readonly panels = new Map<number | null, Panel>();
	initial?: Pick<Resume, "tree" | "focus">;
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
		return { ...this.layout, resume };
	}
	async load(layout: Layout | null, dashboard = false) {
		if (!layout) {
			this.show(
				dashboard
					? "dashboard"
					: this.pages().find((p) => p.parent === null)?.id,
			);
			return;
		}
		this.slots = [...new Set(layout.tabs)];
		for (const id of layout.collapsed) this.collapsed.add(id);
		const tabs = this.tabs;
		const resume = layout.resume;
		if (resume) {
			if (resume.global) this.panels.set(null, resume.global);
			this.initial = {
				tree: resume.tree,
				focus:
					resume.all || tabs.some((p) => p.id === layout.selected)
						? resume.focus
						: "markdown",
			};
			for (const { id, body } of tabs) {
				const panel = resume.panels[id];
				if (panel) this.panels.set(id, panel);
				const position = resume.positions[id];
				if (position && (await fingerprint(body)) === position.hash)
					this.positions.set(id, { ...position, body });
			}
		}
		if (dashboard) {
			this.initial = { tree: resume?.tree ?? 0 };
			this.show("dashboard");
		} else
			this.show(
				resume?.all
					? "all"
					: (tabs.find((page) => page.id === layout.selected)?.id ??
							tabs[0]?.id),
			);
	}
	reveal(id: number) {
		for (const parent of indexTree(this.pages(), this.collapsed).ancestors(id))
			this.collapsed.delete(parent);
	}
	open(id: number) {
		if (!this.slots.includes(id)) this.slots.push(id);
	}
	private show(id?: Destination) {
		this.selected = id ?? null;
		this.skipCurrent();
		if (typeof id === "number") {
			this.open(id);
			this.reveal(id);
		}
	}
	visit(id?: Destination) {
		if (id !== this.selected) {
			if (this.selected !== null) this.history.back.push(this.selected);
			this.history.forward = [];
		}
		this.show(id);
	}
	close(id: number) {
		const tabs = this.tabs;
		const index = tabs.findIndex((p) => p.id === id);
		if (index === -1) return;
		this.slots = this.slots.filter((slot) => slot !== id);
		if (id === this.selected)
			this.visit((tabs[index + 1] ?? tabs[index - 1])?.id);
	}
	get back() {
		return this.history.back.length > 0;
	}
	get forward() {
		return this.history.forward.length > 0;
	}
	travel(direction: Direction) {
		const id = this.history[direction].pop();
		if (id === undefined) return;
		if (this.selected !== null)
			this.history[direction === "back" ? "forward" : "back"].push(
				this.selected,
			);
		this.show(id);
	}
	// Closing the final tab or removing history targets can bring equal
	// visits together. The next destination must differ from the selection.
	private skipCurrent() {
		for (const stack of Object.values(this.history)) {
			while (stack.at(-1) === this.selected) stack.pop();
		}
	}
	prune() {
		const live = new Set(this.pages().map((p) => p.id));
		this.history.back = this.history.back.filter(
			(id) => typeof id !== "number" || live.has(id),
		);
		this.history.forward = this.history.forward.filter(
			(id) => typeof id !== "number" || live.has(id),
		);
		this.skipCurrent();
	}
}
