import { key as targetKey } from "./beside/related";
import type { SeeBridge, Target } from "./dashboard/contract";
import { See } from "./dashboard/see";
import { type Draft, Drafts, type Receipt } from "./drafts";
import { type Choice, choice, membership } from "./frame/spaces";
import {
	type Change as JournalChange,
	JournalSettings,
	type Setting,
} from "./journal-settings";
import {
	type Direction,
	type Layout,
	Navigation,
	type Tab,
} from "./navigation";
import { type Change, indexTree, nameOf, type Tree } from "./tree";
import { writing as replies } from "./writing/session";

type Creation = {
	copy?: Pick<Page, "title" | "body">;
	kind: "create";
	token: string;
	parent: number | null;
};
export type Page = {
	revision: number;
	id: number;
	parent: number | null;
	title: string;
	body: string;
};
type Action = Creation | Change;
type Command = Action & { treeVersion: number };
type Snapshot = { sequence: number; tree: Tree; rows: Conversation[] };
type Result<T = object> =
	| { status: "stale" }
	| ({ status: "changed"; tree: Tree } & T);

export type Provider = "claude" | "codex";
export type Conversation = {
	delegations?: Record<string, string>;
	name?: string;
	provider: Provider;
	key: string;
	number: number | null;
	nodes: number[];
	cwd: string;
	profile: string;
	bound: boolean;
	imported: boolean;
};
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
	trustRoot?: string;
	profile?: string;
};
type Request =
	| { action: "preview"; provider: Provider }
	| { action: "list" | "browse" }
	| { action: "open" | "check" | "link"; key: string }
	| { action: "start"; key: string; acknowledged: string[] };
declare global {
	interface Window {
		pages: SeeBridge & {
			copyNodeNumber(id: number): Promise<void>;
			frame(action: "minimize" | "maximize" | "close"): void;
			act: import("./writing/session").ActBridge["act"];
			pageHistory: import("./page-history").HistoryRequests;
			journalLinks(
				page: number | null,
				rig?: string,
			): Promise<import("./journal-links").Links>;
			setJournalLink(
				page: number,
				change: import("./journal-links").Membership,
			): Promise<boolean>;
			journalAuto(id: string, change?: JournalChange): Promise<Setting>;
			journal(id: string): Promise<import("./journal").Snapshot>;
			journalSource(
				id: string,
				to: number,
			): Promise<{ turns: import("./turns").Turn[] }>;
			journalNow(
				id: string,
			): Promise<{ outcome: import("./journal").JournalResult }>;
			usage(id: string): Promise<{ usage?: Usage }>;
			talk: import("./conversation/talk").Bridge["talk"];
			onTalk: import("./conversation/talk").Bridge["onTalk"];
			watches(): Promise<Watch[] | undefined>;
			onConnection(listener: (connected: boolean) => void): void;
			checkpoint(id: number, draft: Draft | null): Promise<boolean>;
			onChange(listener: (sequence: number) => void): void;
			snapshot(): Promise<Snapshot | undefined>;
			list(): Promise<
				(Snapshot & { layout: Layout | null; drafts: Draft[] }) | undefined
			>;
			conversation(request: Request & { page: number | null }): Promise<Reply>;
			remember(layout: Layout): Promise<void>;
			change(request: Change & { treeVersion: number }): Promise<Result>;
			create(
				request: Creation & { treeVersion: number },
			): Promise<Result<{ page: Page }>>;
			save(page: Page): Promise<Receipt>;
			onClose(drain: () => Promise<boolean>): void;
		};
	}
}

export class Workspace {
	readonly see: See;
	pages: Page[] = [];
	spaces = [
		{
			choice: choice("All", "All of this computer"),
			view: new Navigation(() => this.pages),
		},
	];
	current = this.spaces[0];
	previous?: string;
	get navigation() {
		return this.current.view;
	}
	get all() {
		return this.current === this.spaces[0];
	}
	get scopes() {
		const rows = new Map(this.see.snapshot?.rows.map((r) => [r.id, r]));
		const tree = this.pages.map((p) => ({
			id: String(p.id),
			name: nameOf(p),
			parent: p.parent === null ? null : String(p.parent),
			tasks: 0,
		}));
		const titles = new Map(tree.map((n) => [n.id, n.name]));
		return membership(
			this.conversations.map((r) => {
				const status = rows.get(String(r.number));
				return {
					id: r.key,
					number: r.number,
					agent: r.provider,
					name:
						r.name ??
						status?.name ??
						(r.number === null
							? "Claude"
							: (r.provider === "codex" ? "Codex" : "Claude") +
								" #" +
								r.number),
					section: status?.section,
					activity: status?.activity,
					reason: status?.reason,
					nodes: r.nodes.map((id) => [
						{ id: String(id), name: titles.get(String(id)) ?? "" },
					]),
				};
			}),
			tree,
			this.spaces.map((s) => s.choice),
		);
	}
	get scope() {
		return this.scopes[this.spaces.indexOf(this.current)];
	}
	get directory() {
		if (this.all) return this.conversations;
		const { members } = this.scope;
		return this.conversations.filter((r) => members.has(r.key));
	}
	get dashboard() {
		const snapshot = this.see.snapshot;
		if (!snapshot || this.all) return snapshot;
		const members = this.directory;
		const ids = new Set(members.map((r) => String(r.number)));
		const checkedIds = snapshot.checkedIds.filter((id) => ids.has(id));
		const nodes = this.scope.ids;
		const inside = (r: { id: string }) => ids.has(r.id);
		return {
			...snapshot,
			checkedIds,
			checked: checkedIds.length,
			total: members.filter((r) => r.bound && r.provider === "codex").length,
			rows: snapshot.rows.filter(inside).map((r) => ({
				...r,
				nodes: r.nodes.filter((path) => nodes.has(path.at(-1)?.id ?? "")),
			})),
			terminal: snapshot.terminal.filter(inside),
			failed: snapshot.failed.filter(inside),
			issues: snapshot.issues?.filter(inside),
		};
	}
	switchSpace(id: string) {
		if (!this.canNavigate) return;
		const next = this.spaces.find((s) => s.choice.id === id);
		if (!next || next === this.current) return;
		this.navigation.place = this.capture();
		this.previous = this.current.choice.id;
		this.current = next;
		this.navigation.initial = this.navigation.place;
		this.render("commit");
	}
	editSpace(c: Choice, remove = false, node?: number) {
		if (!this.canManage) return false;
		const existing = this.spaces.find((s) => s.choice.id === c.id);
		if (remove) {
			if (this.current === existing) this.switchSpace("All");
			this.spaces = this.spaces.filter((s) => s !== existing);
			if (this.previous === c.id) this.previous = undefined;
		} else {
			if (existing) existing.choice = c;
			else {
				const view = new Navigation(() => this.pages);
				view.visit("dashboard");
				this.spaces.push({ choice: c, view });
			}
			this.switchSpace(c.id);
			if (node !== undefined) this.navigation.visit(node);
		}
		this.run(async () => {
			await this.remember();
		});
		return true;
	}
	get owner(): Target | undefined {
		const node = this.active;
		if (node) return { kind: "node", id: String(node.id), name: nameOf(node) };
		const row = this.conversations.find(
			(r) => r.key === this.navigation.middle,
		);
		if (row)
			return {
				kind: "conversation",
				id: String(row.number),
				name: row.name ?? `Codex #${row.number}`,
			};
		return undefined;
	}
	beside(t?: Target, from?: Target) {
		const owner = this.owner;
		if (!owner || !this.canNavigate) return;
		const id = targetKey(owner);
		const sides = this.navigation.sides;
		const extra = sides.get(id)?.extra ?? [];
		if (t && targetKey(t) === id) t = undefined;
		if (this.active) {
			const row = t?.kind === "conversation" ? this.rowFor(t) : undefined;
			if (row?.nodes.includes(this.active.id))
				return this.panel(this.active.id, row.key);
			this.navigation.panels.delete(this.active.id);
		}
		if (
			t &&
			from &&
			targetKey(from) !== id &&
			!extra.some((x) => targetKey(x.target) === targetKey(t))
		)
			extra.unshift({ target: t, source: from });
		sides.set(id, { open: t && targetKey(t), extra });
		this.render();
	}
	forget(targets: Target[]) {
		const owner = this.owner;
		if (!owner || !this.canNavigate) return;
		const side = this.navigation.sides.get(targetKey(owner));
		if (!side) return;
		const removed = new Set(targets.map(targetKey));
		side.extra = side.extra.filter((x) => !removed.has(targetKey(x.target)));
		if (side.open && removed.has(side.open)) side.open = undefined;
		this.render();
	}
	rowFor(target: Target) {
		return this.conversations.find(
			(r) =>
				r.bound && r.provider === "codex" && String(r.number) === target.id,
		);
	}
	resolveTarget(t: Target) {
		if (t.kind === "node") {
			const page = this.pages.find((p) => String(p.id) === t.id);
			return page ? { ...t, name: nameOf(page) } : undefined;
		}
		const row = this.rowFor(t);
		return row
			? {
					...t,
					name:
						row.name ??
						this.see.snapshot?.rows.find((r) => r.id === t.id)?.name ??
						t.name,
				}
			: undefined;
	}
	openTarget(t: Target, background = false) {
		if (t.kind === "node") this.select(Number(t.id), background);
		else {
			const row = this.rowFor(t);
			if (row) this.middle(row.key, background);
		}
	}
	mark(values: Partial<Choice>) {
		if (!this.canNavigate) return;
		Object.assign(this.current.choice, values);
		this.run(async () => {
			await this.remember();
		});
	}
	nameTab(tab: Tab, name: string) {
		if (!this.canNavigate) return;
		if (name.trim()) this.navigation.names.set(tab, name.trim());
		else this.navigation.names.delete(tab);
		this.run(async () => {
			await this.remember();
		});
	}

	readonly journals = new JournalSettings(
		() => this.render(),
		() => this.closing,
	);
	readonly drafts = new Drafts(
		() => {
			this.generation++;
			this.schedule();
			this.render();
		},
		(id, revision, adopted) => {
			if (adopted) this.resetEditor(id);
			this.pages = this.pages.map((page) =>
				page.id === id ? { ...page, revision } : page,
			);
			this.revisions.set(id, revision);
		},
		() => !this.moving,
	);
	loaded = false;
	private error?: "open" | "layout" | "refresh";
	operation?: Action["kind"];
	notice?: { kind: Action["kind"]; stale: boolean; retry?: Command };
	treeVersion = 0;
	// Keep the last known revision through deletion so restore can reuse
	// an unchanged editor session, even when its tab was closed.
	private revisions = new Map<number, number>();
	readonly resets = new Map<number, number>();
	private connected = true;
	private sequence = -1;
	private wanted = -1;
	private timer?: number;
	private reading?: Promise<void>;
	private delay = 100;
	undo: number | null = null;
	focusRow?: number | null;

	private moving?: Promise<void>;
	closing = false;
	private generation = 0;

	constructor(private render: (mode?: "commit") => void) {
		this.see = new See(window.pages, () => this.render());
		replies.subscribe(() => this.render());
		window.pages.onConnection((connected) => {
			if (this.connected === connected) return;
			this.connected = connected;
			this.see.connect(connected);
			this.generation++;
			this.drafts.offline = true;
			if (connected && !this.loaded && !this.busy) this.run(() => this.open());
			else this.schedule();
			this.render();
		});
		window.pages.onChange((sequence) => {
			this.wanted = Math.max(this.wanted, sequence);
			this.schedule();
		});
		window.pages.onClose(async () => {
			// Until list and layout load, no editor can have accepted input.
			// Closing cancels startup and leaves the last saved view intact.
			if (!this.loaded) {
				this.closing = true;
				return true;
			}
			const view = this.capture();
			const savedReplies = replies.close();
			const inFlight = this.moving;
			this.generation++;
			this.closing = true;
			this.render();
			await inFlight;
			const [pagesSaved, repliesSaved, settingsSaved] = await Promise.all([
				this.drafts.flush(),
				savedReplies,
				this.journals.drain(),
			]);
			if (
				settingsSaved &&
				repliesSaved &&
				!(inFlight && (this.failure || this.notice)) &&
				pagesSaved
			) {
				if (await this.remember(view)) return true;
			}
			replies.resume();
			this.closing = false;
			this.schedule();
			this.render();
			return false;
		});
		this.run(() => this.open());
	}
	private get synchronized() {
		return !this.drafts.offline && this.sequence >= this.wanted;
	}
	private schedule(delay = 0) {
		if (
			!this.loaded ||
			!this.connected ||
			this.busy ||
			this.drafts.saving ||
			this.reading ||
			this.timer !== undefined ||
			this.synchronized
		)
			return;
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			if (
				this.busy ||
				this.drafts.saving ||
				!this.connected ||
				this.synchronized
			)
				return;
			this.reading = this.refresh().finally(() => {
				this.reading = undefined;
				this.schedule(this.delay);
			});
		}, delay);
	}
	private async refresh() {
		const generation = this.generation;
		const snapshot = await window.pages.snapshot().catch(() => undefined);
		if (this.busy || this.drafts.saving || generation !== this.generation)
			return;
		if (snapshot && snapshot.sequence >= this.wanted) {
			this.accept(snapshot);
			this.render("commit");
			this.delay = 100;
		} else this.delay = Math.min(2000, this.delay * 2);
	}
	private accept(snapshot: Snapshot) {
		this.sequence = snapshot.sequence;
		this.setRows(snapshot.rows);
		this.apply(snapshot.tree);
		if (this.connected && this.drafts.offline) {
			this.drafts.offline = false;
			if (this.drafts.waiting) void this.drafts.flush();
		}
		if (this.error === "refresh") this.error = undefined;
	}
	private async reload(discard?: number) {
		await this.reading;
		const snapshot = await window.pages.snapshot().catch(() => undefined);
		if (!snapshot || snapshot.sequence < Math.max(this.wanted, this.sequence)) {
			this.error = "refresh";
			return false;
		}
		if (discard !== undefined) this.release(discard);
		this.accept(snapshot);
		return true;
	}
	capture: () => { tree: number; focus?: string } = () => ({ tree: 0 });
	private async remember(view = this.capture()) {
		try {
			this.navigation.place = view;
			const [base, ...spaces] = await Promise.all(
				this.spaces.map(async ({ choice, view }) => ({
					choice,
					view: await view.snapshot(view.place),
				})),
			);
			await window.pages.remember({
				...base.view,
				choice: base.choice,
				spaces,
				currentSpace: this.current.choice.id,
			});
			this.error = undefined;
			return true;
		} catch {
			this.error = "layout";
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
		return this.loaded && !this.busy;
	}
	get canManage() {
		return this.canNavigate && !this.drafts.offline && !this.failure;
	}
	get failure() {
		if (this.drafts.copyErrors.size) return "checkpoint";
		return this.drafts.failed.size
			? "save"
			: replies.failed
				? "reply"
				: (this.error ?? (this.drafts.conflicts.size ? "conflict" : undefined));
	}
	// Serialize navigation while Core works. Text stays writable unless that
	// operation can remove or replace this particular draft.
	private replacing: readonly number[] = [];
	frozen(id: number) {
		return this.closing || this.replacing.includes(id);
	}
	edit(id: number, change: Partial<Pick<Page, "title" | "body">>) {
		const active = this.pages.find((p) => p.id === id);
		if (!active || this.frozen(id)) return;
		const page = { ...active, ...change };
		this.pages = this.pages.map((p) => (p.id === id ? page : p));
		this.drafts.edit(page);
		this.render();
	}
	dismissNotice() {
		this.notice = undefined;
		this.render();
	}
	retry() {
		if (this.busy || !this.failure) return;
		if (this.failure === "save" || this.failure === "checkpoint")
			this.drafts.retry();
		else if (this.failure === "reply") replies.retry();
		else if (this.error === "refresh")
			this.run(async () => {
				await this.drafts.flush();
				await this.reload();
			});
		else if (this.error === "open") this.run(() => this.open());
		else if (this.error === "layout")
			this.run(async () => {
				if (await this.drafts.flush()) await this.remember();
			});
	}
	create(parent: number | null) {
		if (
			!this.canManage ||
			(parent !== null && !this.pages.some((p) => p.id === parent))
		)
			return;
		this.command({
			kind: "create",
			token: crypto.randomUUID(),
			parent,
			treeVersion: this.treeVersion,
		});
	}
	showDashboard(nodes = false) {
		if (!this.canNavigate) return;
		this.navigation.visit(nodes ? "nodes" : "dashboard");
		this.render("commit");
	}
	resize(width?: number) {
		this.navigation.rail.width = width;
		this.render();
	}
	middle(key: string, background = false) {
		if (
			!this.canNavigate ||
			!this.conversations.some(
				(row) => row.key === key && row.bound && row.provider === "codex",
			)
		)
			return;
		if (background) this.navigation.open(`chat:${key}`);
		else this.navigation.visit(`chat:${key}`);
		this.render("commit");
	}
	journal(key: string, open: boolean) {
		if (!this.canNavigate) return;
		if (open) this.navigation.journals.add(key);
		else this.navigation.journals.delete(key);
		this.render();
	}
	returnFromChat() {
		if (this.navigation.back) this.travel("back");
		else this.showDashboard();
	}
	selectTab(tab: Tab) {
		if (typeof tab === "number") this.select(tab);
		else this.middle(tab.slice(5));
	}
	showConversations() {
		if (!this.canNavigate) return;
		this.navigation.visit("all");
		this.render("commit");
	}
	panel(page: number | null, key?: string, journal = false) {
		if (!this.canNavigate) return;
		if (page === null) this.navigation.visit("all");
		else {
			const side = this.navigation.sides.get(`node/${page}`);
			if (side) side.open = undefined;
		}
		if (key) this.navigation.panels.set(page, { key, journal });
		else this.navigation.panels.delete(page);
		this.render();
	}
	select(id: number, background = false) {
		if (!this.canNavigate || !this.pages.some((p) => p.id === id)) return;
		if (
			background &&
			(this.active ||
				this.navigation.all ||
				this.navigation.dashboard ||
				this.navigation.nodes)
		)
			this.navigation.open(id);
		else this.navigation.visit(id);
		this.render("commit");
	}
	closeTab(id: Tab) {
		if (!this.canNavigate) return;
		const nav = this.navigation;
		nav.close(id);
		const closed = nav.closed;
		if (closed)
			window.setTimeout(() => {
				if (nav.closed === closed) {
					nav.closed = undefined;
					this.render();
				}
			}, 8000);
		this.render("commit");
	}
	undoClose() {
		if (!this.canNavigate) return;
		this.navigation.undoClose();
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
	change(action: Change, treeVersion = this.treeVersion) {
		if (this.canManage) this.command({ ...action, treeVersion });
	}
	restore() {
		if (this.undo !== null) this.change({ kind: "restore", id: this.undo });
	}
	async bringBack(id: number, revision: number, to: number) {
		if (
			!this.canManage ||
			this.dirty ||
			this.active?.id !== id ||
			this.active.revision !== revision
		)
			return false;
		let confirmed = false;
		this.run(async () => {
			const result = await window.pages
				.pageHistory({ Revert: { id, revision, to } })
				.catch(() => undefined);
			const refreshed = await this.reload();
			confirmed = refreshed && !!result && "id" in result && result.id === id;
		}, [id]);
		await this.moving;
		return confirmed;
	}
	private resetEditor(id: number) {
		this.resets.set(id, (this.resets.get(id) ?? 0) + 1);
	}
	private release(id: number) {
		this.drafts.remove(id);
		this.resetEditor(id);
		this.revisions.delete(id);
	}
	private apply(tree: Tree, action?: Change) {
		const selected = this.active?.id;
		const order = [...indexTree(this.pages, this.collapsed).visible()];
		this.treeVersion = tree.treeVersion;
		this.undo = tree.undo;
		this.drafts.reconcile(tree.pages);
		this.pages = tree.pages.map((page) => {
			const draft = this.drafts.get(page.id);
			if (draft) return { ...draft, parent: page.parent };
			const prior = this.revisions.get(page.id);
			if (prior !== undefined && prior !== page.revision)
				this.resetEditor(page.id);
			this.revisions.set(page.id, page.revision);
			return page;
		});
		if (selected !== undefined && !this.active) {
			const start = order.indexOf(
				action?.kind === "delete" ? action.roots[0] : selected,
			);
			const live = new Set(this.scope.tree.map((p) => Number(p.id)));
			this.navigation.visit(
				order.slice(start + 1).find((id) => live.has(id)) ??
					order.slice(0, start).findLast((id) => live.has(id)) ??
					this.navigation.tabs[0]?.id ??
					(this.all ? this.pages[0]?.id : "dashboard"),
			);
		}
		if (
			this.loaded &&
			!this.active &&
			!this.navigation.all &&
			!this.navigation.dashboard &&
			!this.navigation.nodes &&
			this.navigation.tabs.length
		)
			this.navigation.visit(this.navigation.tabs[0].id);
		for (const { view } of this.spaces) {
			view.prune();
			if (
				view !== this.navigation &&
				typeof view.selected === "number" &&
				!view.active
			)
				view.visit("dashboard");
		}
		if (action?.kind === "restore") this.navigation.visit(action.id);
		if (this.active) this.navigation.reveal(this.active.id);
		if (action) {
			this.focusRow =
				action.kind === "move" ? action.roots[0] : (this.active?.id ?? null);
			if (this.focusRow !== null) this.navigation.reveal(this.focusRow);
		}
	}
	conversations: Conversation[] = [];
	readonly conversationNumbers = new Map<string, number>();
	private setRows(rows: Conversation[]) {
		this.conversations = rows;
		for (const row of rows)
			if (row.number !== null)
				this.conversationNumbers.set(row.key, row.number);
	}
	working = false;
	async conversation(page: number | null, request: Request) {
		if (
			!this.canManage ||
			(this.navigation.all || this.navigation.dashboard || this.navigation.nodes
				? null
				: this.active?.id) !== page
		)
			return;
		let reply: Reply | undefined;
		this.working = true;
		this.run(async () => {
			try {
				if (this.dirty && !(await this.drafts.flush())) return;
				if (page === null && !this.all && request.action === "start") {
					// The preview key becomes the Rig key. Save membership first so
					// losing the launch receipt cannot strand the chat outside its space.
					this.current.choice.started ??= [];
					const chats = this.current.choice.started;
					if (!chats.includes(request.key)) chats.push(request.key);
					if (!(await this.remember())) return;
				}
				reply = await window.pages.conversation({ ...request, page });
				if (reply.rows) this.setRows(reply.rows);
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
	private run(task: () => Promise<void>, replacing: readonly number[] = []) {
		this.replacing = replacing;
		this.generation++;
		this.moving = task().finally(() => {
			this.replacing = [];
			this.operation = undefined;
			this.moving = undefined;
			// Reconcile the command's tree before dispatching edits made during it.
			// Local recovery checkpoints keep running throughout.
			if (this.drafts.waiting) void this.drafts.flush();
			this.render("commit");
			this.schedule();
		});
		this.render();
	}
	private async open() {
		try {
			const result = await window.pages.list();
			if (this.closing) return;
			if (!result) {
				window.setTimeout(() => {
					if (!this.loaded && !this.closing) {
						this.error = "open";
						this.render();
					}
				}, 4000);
				return;
			}
			this.drafts.restore(result.drafts);
			this.drafts.offline = true;
			this.accept(result);
			const layout = result.layout;
			if (layout?.choice) this.spaces[0].choice = layout.choice;
			await this.navigation.load(layout, !!layout?.spaces?.length);
			for (const saved of layout?.spaces ?? []) {
				const view = new Navigation(() => this.pages);
				await view.load(saved.view, true);
				this.spaces.push({ choice: saved.choice, view });
			}
			this.current =
				this.spaces.find((s) => s.choice.id === layout?.currentSpace) ??
				this.spaces[0];
			if (!layout?.spaces && layout?.rail) {
				const rail = this.navigation.rail;
				if (rail.folded) rail.folded = rail.folded.map((i) => i + 1);
				if (rail.full !== undefined) rail.full++;
				if (rail.sizes) rail.sizes.unshift(75);
			}
			this.loaded = true;
			this.error = undefined;
		} catch {
			if (!this.closing) this.error = "open";
		}
	}
	retryCommand() {
		const retry = this.notice?.retry;
		if (retry && this.canManage) this.command(retry, true);
	}
	private command(command: Command, retry = false) {
		this.run(
			async () => {
				if (!(await this.drafts.flush())) return;
				if (retry && !(await this.reload())) return;
				this.notice = undefined;
				if (command.treeVersion !== this.treeVersion) {
					this.notice = { kind: command.kind, stale: true };
					if (command.kind === "delete") this.focusRow = command.roots[0];
					return;
				}
				await this.execute(command);
			},
			command.kind === "delete" ? command.expected : [],
		);
	}
	private async execute(command: Command, copy?: Page) {
		const { kind } = command;
		this.operation = kind;
		this.render();
		try {
			if (command.kind === "create") {
				const result = await window.pages.create(command);
				if (result.status === "changed") {
					if (copy) {
						const saved = result.tree.pages.find(
							(p) => p.id === result.page.id,
						);
						if (saved?.title !== copy.title || saved.body !== copy.body) {
							const prior = this.drafts.copy(copy.id);
							if (prior)
								await this.drafts.prepareCopy(copy.id, {
									...prior,
									changed: true,
								});
							this.apply(result.tree);
							return;
						}
						this.release(copy.id);
					}
					this.apply(result.tree);
					if (!this.all && !this.scope.ids.has(String(result.page.id)))
						this.current.choice.roots.push(String(result.page.id));
					this.navigation.visit(result.page.id);
					if (!this.all) await this.remember();
					return;
				}
			} else {
				const result = await window.pages.change(command);
				if (result.status === "changed") {
					this.apply(result.tree, command);
					return;
				}
			}
			this.notice = { kind, stale: true };
		} catch {
			this.notice = { kind, stale: false, retry: copy ? undefined : command };
		}
		await this.reload();
		if (
			command.kind === "delete" &&
			this.pages.some((p) => p.id === command.roots[0])
		)
			this.focusRow = command.roots[0];
	}
	resolve(id: number, keep: boolean) {
		const copy = this.drafts.get(id);
		if (!copy || !this.drafts.conflicts.has(id) || this.busy) return;
		this.run(async () => {
			await this.drafts.flush();
			if (!keep) {
				await this.reload(id);
				return;
			}
			const previous = this.drafts.copy(id);
			if ((previous || this.error === "refresh") && !(await this.reload()))
				return;
			const { title, body } = copy;
			// A lost receipt must not turn a second explicit Keep into another insert.
			const token =
				previous?.title === title && previous.body === body && !previous.changed
					? previous.token
					: crypto.randomUUID();
			if (!(await this.drafts.prepareCopy(id, { token, title, body }))) return;
			this.notice = undefined;
			await this.execute(
				{
					kind: "create",
					parent: null,
					token,
					copy: { title, body },
					treeVersion: this.treeVersion,
				},
				copy,
			);
		}, [id]);
	}
}
