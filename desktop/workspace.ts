import { Drafts, type SaveFailure } from "./drafts";
import { type Direction, type Layout, Navigation } from "./navigation";
import { replies, subscribe } from "./replies";
import { type Change, indexTree, type Tree } from "./tree";

type Creation = { kind: "create"; token: string; parent: number | null };
export type Page = {
	id: number;
	parent: number | null;
	title: string;
	body: string;
};
type Destination = "open" | "layout" | Creation | Change;
export type Provider = "claude" | "codex";
export type Activity = Record<string, "Working" | "Idle" | "Unloaded">;
export type Conversation = {
	delegations?: Record<string, string>;
	name?: string;
	provider: Provider;
	key: string;
	number: number;
	page: number;
	cwd: string;
	profile: string;
	bound: boolean;
	imported: boolean;
};
export type Assignment = { task: string; turn: string; texts: string[] };
export type Usage = {
	input: number;
	cached: number | null;
	output: number;
	reasoning: number | null;
	total: number;
};
export type Watch = {
	worker: string;
	coordinator: string;
	task: string;
	deadlineMs: number;
	state: "pending" | "stopped" | "uncertain" | "queued" | "observed";
};
export type Candidate = {
	id: string;
	name: string | null;
	preview: string | null;
	cwd: string;
	source: string | null;
	updated: number | null;
};
export type Reply = {
	candidates?: Candidate[];
	rows?: Conversation[];
	message?: string;
	key?: string;
	cwd?: string;
	nodes?: string;
	profile?: string;
};
type Request =
	| { action: "preview"; provider: Provider }
	| { action: "list" | "browse" }
	| { action: "open" | "check" | "link"; key: string }
	| { action: "start"; key: string; acknowledged: string[] };
declare global {
	interface Window {
		pages: {
			journalLinks(page: number): Promise<import("./journal-links").Links>;
			setJournalLink(
				page: number,
				change: import("./journal-links").Membership,
			): Promise<boolean>;
			journalAuto(
				id: string,
				change?: {
					mode: "enable" | "pause" | "resolve";
					version: string;
					attempt?: string;
				},
			): Promise<import("./journal-auto").Setting>;
			journal(id: string): Promise<import("./journal").Snapshot>;
			journalSource(
				id: string,
				to: number,
			): Promise<{ turns: import("./turns").Turn[] }>;
			journalNow(
				id: string,
			): Promise<{ outcome: import("./journal").JournalResult }>;
			usage(id: string): Promise<{ usage?: Usage }>;
			saveChat(id: string, text: string): Promise<boolean | undefined>;
			recoverChat(
				id: string,
			): Promise<
				| { client: string; text: string }
				| { state: "editing"; text: string }
				| null
				| undefined
			>;
			discardChat(
				id: string,
				client: string,
				text: string,
			): Promise<boolean | undefined>;
			readChat(
				id: string,
			): Promise<{ turns?: import("./turns").Turn[]; error?: string }>;
			sendChat(
				id: string,
				client: string,
				text: string,
			): Promise<{
				queued?: true;
				saved?: true;
				error?: string;
				warning?: string;
			}>;
			notify(
				request: Assignment &
					Pick<Watch, "worker" | "coordinator"> & { page: number },
			): Promise<Watch | "unknown" | undefined>;
			watches(): Promise<Watch[] | undefined>;
			activity(page: number): Promise<Activity | undefined>;
			summaries(): Promise<{ rows: Conversation[]; pages: Page[] } | undefined>;
			list(): Promise<{
				tree: Tree;
				layout: Layout | null;
				rows: Conversation[];
			}>;
			conversation(request: Request & { page: number }): Promise<Reply>;
			remember(layout: Layout): Promise<void>;
			change(request: Change): Promise<Tree | null>;
			create(request: Creation): Promise<Page>;
			save(page: Page): Promise<null | SaveFailure>;
			onClose(drain: () => Promise<boolean>): void;
		};
	}
}

export class Workspace {
	pages: Page[] = [];
	readonly navigation = new Navigation(() => this.pages);
	readonly drafts = new Drafts(() => this.render());
	loaded = false;
	private error?: "open" | "layout";
	private pending?: Creation | Change;
	undo: number | null = null;
	focusRow?: number | null;
	staleDeletion = false;
	private moving?: Promise<void>;
	private closing = false;
	private generation = 0;

	constructor(private render: (mode?: "commit") => void) {
		subscribe(() => this.render());
		window.pages.onClose(async () => {
			const view = this.loaded ? this.capture() : undefined;
			const savedReplies = replies.close();
			const inFlight = this.moving;
			this.generation++;
			this.closing = true;
			this.render();
			await inFlight;
			const pagesSaved = await this.drafts.flush();
			if ((await savedReplies) && !(inFlight && this.failure) && pagesSaved) {
				if (!view) return true;
				if (await this.remember(view)) return true;
			}
			replies.resume();
			this.closing = false;
			this.render();
			return false;
		});
		this.navigate("open");
		window.setInterval(() => this.refresh(), 1000);
	}
	private async refresh() {
		if (!this.loaded || this.busy) return;
		const generation = this.generation;
		const clean = new Set(this.pages.filter((p) => !this.drafts.has(p.id)));
		const result = await window.pages.summaries().catch(() => undefined);
		if (!result || this.busy || generation !== this.generation) return;
		const rowsChanged =
			JSON.stringify(result.rows) !== JSON.stringify(this.conversations);
		const pagesChanged = !this.pending && this.mergePages(result.pages, clean);
		if (rowsChanged) this.conversations = result.rows;
		if (pagesChanged || rowsChanged) this.render();
	}

	// Foreground tree changes have drained drafts and own topology. A poll
	// may add pages but cannot remove one or replace a revision edited during IO.
	private mergePages(incoming: Page[], clean?: Set<Page>) {
		const current = new Map(this.pages.map((p) => [p.id, p]));
		const active = this.active;
		const pages = incoming.map((page) => {
			const local = current.get(page.id);
			if (!local) return page;
			current.delete(page.id);
			if (
				local === active ||
				(clean && (!clean.has(local) || this.drafts.has(page.id)))
			)
				return local.parent === page.parent
					? local
					: { ...local, parent: page.parent };
			return local.title === page.title &&
				local.body === page.body &&
				local.parent === page.parent
				? local
				: page;
		});
		if (clean && current.size) return false;
		if (
			pages.length === this.pages.length &&
			pages.every((p, i) => p === this.pages[i])
		)
			return false;
		this.pages = pages;
		return true;
	}
	capture: () => { tree: number; focus?: string } = () => ({ tree: 0 });
	private async remember(view = this.capture()) {
		try {
			await window.pages.remember(await this.navigation.snapshot(view));
			this.error = undefined;
			return true;
		} catch {
			if (!this.pending) this.error = "layout";
			return false;
		}
	}
	get collapsed() {
		return this.navigation.collapsed;
	}
	get active() {
		return this.navigation.active;
	}
	get dirty() {
		return this.drafts.dirty;
	}
	get busy() {
		return !!this.moving || this.closing;
	}
	get canNavigate() {
		return this.loaded && !this.busy && !this.pending;
	}
	get canManage() {
		return this.canNavigate && !this.failure;
	}
	get operation() {
		return this.moving ? this.pending?.kind : undefined;
	}
	get failure() {
		return this.drafts.failed.size
			? "save"
			: replies.failed
				? "reply"
				: (this.error ?? (!this.moving ? this.pending?.kind : undefined));
	}
	get frozen() {
		return this.busy || (!!this.pending && this.pending.kind !== "create");
	}

	edit(id: number, change: Partial<Pick<Page, "title" | "body">>) {
		const active = this.active;
		if (active?.id !== id || this.frozen) return;
		const page = { ...active, ...change };
		this.pages = this.pages.map((p) => (p.id === id ? page : p));
		this.staleDeletion = false;
		this.drafts.edit(page);
		this.render();
	}
	dismissNotice() {
		this.staleDeletion = false;
		this.render();
	}
	retry() {
		if (this.busy || !this.failure) return;
		if (this.failure === "save") this.drafts.retry();
		else if (this.failure === "reply") replies.retry();
		else this.navigate(this.pending ?? this.error ?? "open");
	}
	create(parent: number | null) {
		if (
			!this.canManage ||
			(parent !== null && !this.pages.some((p) => p.id === parent))
		)
			return;
		this.navigate({ kind: "create", token: crypto.randomUUID(), parent });
	}
	panel(page: number, key?: string, journal = false) {
		if (!this.canNavigate) return;
		if (key) this.navigation.panels.set(page, { key, journal });
		else this.navigation.panels.delete(page);
		this.render();
	}
	select(id: number, background = false) {
		if (!this.canNavigate || !this.pages.some((p) => p.id === id)) return;
		if (background && this.active) this.navigation.open(id);
		else this.navigation.visit(id);
		this.render("commit");
	}
	closeTab(id: number) {
		if (!this.canNavigate) return;
		this.navigation.close(id);
		this.render("commit");
	}
	travel(direction: Direction) {
		if (!this.canNavigate) return;
		this.navigation.travel(direction);
		this.render("commit");
	}
	toggle(id: number) {
		if (!this.canNavigate) return;
		if (!this.collapsed.delete(id)) {
			if (
				this.active &&
				[
					...indexTree(this.pages, this.collapsed).ancestors(this.active.id),
				].includes(id)
			)
				this.navigation.visit(id);
			this.collapsed.add(id);
		}
		this.render("commit");
	}
	change(action: Change) {
		if (this.canManage) this.navigate(action);
	}
	restore() {
		if (this.undo !== null) this.change({ kind: "restore", id: this.undo });
	}
	private apply(tree: Tree, action: Change) {
		const selected = this.active?.id;
		const order = [...indexTree(this.pages, this.collapsed).visible()];
		this.mergePages(tree.pages);
		this.undo = tree.undo;
		if (action.kind === "restore") this.navigation.visit(action.id);
		if (action.kind === "delete") {
			if (selected !== undefined && !this.active) {
				const start = order.indexOf(action.roots[0]);
				const live = new Set(this.pages.map((page) => page.id));
				this.navigation.visit(
					order.slice(start + 1).find((id) => live.has(id)) ??
						order.slice(0, start).findLast((id) => live.has(id)),
				);
			}
			this.navigation.prune();
		}
		this.focusRow =
			action.kind === "move" ? action.roots[0] : (this.active?.id ?? null);
		if (this.focusRow !== null) this.navigation.reveal(this.focusRow);
	}
	conversations: Conversation[] = [];
	working = false;
	async conversation(page: number, request: Request) {
		if (!this.canManage || this.active?.id !== page) return;
		let reply: Reply | undefined;
		this.working = true;
		this.run(async () => {
			try {
				if (this.dirty && !(await this.drafts.flush())) return;
				reply = await window.pages.conversation({ ...request, page });
				if (reply.rows) this.conversations = reply.rows;
			} catch {
				reply = {
					message: "Operation interrupted. Refresh the list before continuing.",
				};
			} finally {
				this.working = false;
			}
		});
		await this.moving;
		return reply;
	}
	private navigate(target: Destination) {
		this.run(() => this.move(target));
	}
	private run(task: () => Promise<void>) {
		this.generation++;
		this.staleDeletion = false;
		this.moving = task().finally(() => {
			// Publish the new rows and focus before the next command can use them.
			this.moving = undefined;
			this.render("commit");
		});
		this.render();
	}
	private async move(target: Destination) {
		if (this.dirty && !(await this.drafts.flush())) return;
		try {
			if (target === "open") {
				const { tree, layout, rows } = await window.pages.list();
				this.conversations = rows;
				this.pages = tree.pages;
				this.undo = tree.undo;
				await this.navigation.load(layout);
				this.loaded = true;
				this.error = undefined;
			} else if (target === "layout") {
				await this.remember();
			} else {
				this.pending = target;
				if (target.kind === "create") {
					const page = await window.pages.create(target);
					this.pages = [...this.pages, page];
					this.navigation.visit(page.id);
				} else {
					const tree = await window.pages.change(target);
					this.staleDeletion = tree === null;
					if (tree) this.apply(tree, target);
					else if (target.kind === "delete") this.focusRow = target.roots[0];
				}
				this.pending = undefined;
			}
		} catch {
			if (!this.loaded) this.error = "open";
		}
	}
}
