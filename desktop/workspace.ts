import { key as targetKey } from "./beside/related";
import type { OpenMode, SeeBridge, Target } from "./dashboard/contract";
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
import { NodeDraft } from "./nodes/draft";
import { linked } from "./nodes/linked";
import { draftChoice, refreshModels } from "./nodes/Models";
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
type Review = { text: string; at: number; more: boolean };
type Snapshot = {
	reviews?: Record<number, Review>;
	proposals?: Record<number, string[]>;
	lockedTitles?: number[];
	sequence: number;
	tree: Tree;
	rows: Conversation[];
};
type Result<T = object> =
	| { status: "stale" }
	| ({ status: "changed"; tree: Tree } & T);

export type Provider = "claude" | "codex";
export type Conversation = {
	ready?: number;
	proposal?: string;
	home?: number;
	main?: boolean;
	titleLocked?: boolean;
	firstWords?: boolean;
	unsent?: string;
	beginning?: number;
	stretches?: import("./work-links").Stretch[];
	delegations?: Record<string, string>;
	pilot?: string;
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
export type Candidate = {
	id: string;
	name: string | null;
	preview: string | null;
	cwd: string;
	source: string | null;
	updated: number | null;
};
export type Reply = {
	interrupted?: boolean;
	candidates?: Candidate[];
	rows?: Conversation[];
	message?: string;
	key?: string;
	cwd?: string;
	trustRoot?: string;
	profile?: string;
};
type Request =
	| {
			action: "write";
			edit: string;
			choice?: import("./nodes/Models").Choice;
			key: string;
			text: string;
			acknowledged: string[];
	  }
	| { action: "preview"; provider: Provider }
	| { action: "list" | "browse" }
	| { action: "open" | "check" | "link" | "restart"; key: string }
	| {
			action: "start";
			choice?: import("./nodes/Models").Choice;
			key: string;
			acknowledged: string[];
	  };
declare global {
	interface Window {
		pages: SeeBridge & {
			onMachines?(
				listen: (state: { active: string; choices: string[] }) => void,
			): () => void;
			machines?(): { active: string; choices: string[] } | null;
			machine(name: string): void;
			models?(
				provider: string,
				key?: string,
			): Promise<import("./nodes/Models").Catalog>;
			copyFolder(path: string): Promise<void>;
			preview(
				op: string,
				value: string,
				cwd?: string,
			): Promise<
				| { src?: string; file?: string; version?: string; token?: string }
				| undefined
			>;
			workspaces(refresh: boolean): Promise<boolean | undefined>;
			screenshot(op: "save", value: Uint8Array): Promise<string>;
			screenshot(op: "preview", id: string): Promise<string>;
			screenshot(op: "copy", id: string): Promise<void>;
			copyNodeNumber(id: number): Promise<void>;
			frame(
				action: "minimize" | "maximize" | "close" | "single" | "other",
			): void;
			act: import("./writing/session").ActBridge["act"];
			nodeGit: import("./nodes/Git").ReadChanges;
			transferFile(
				node: number,
				path: string | null,
			): Promise<boolean | undefined>;
			nodeFiles: import("./nodes/files").ReadFiles;
			living: import("./living/model").Read;
			pageHistory: import("./page-history").HistoryRequests;
			refreshNode(node: number): Promise<boolean>;
			suggestTitles(request: {
				node?: number;
				rig?: string;
				hint: string;
				current: string;
				previous: string[];
			}): Promise<string[]>;
			organize(change: import("./nodes/Home").Change): Promise<boolean>;
			workLink(change: import("./work-links").WorkChange): Promise<boolean>;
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
			talk: import("./conversation/talk").Bridge["talk"] &
				import("./Background").BackgroundTalk &
				import("./conversation/transfers").TransferTalk;
			onTalk: import("./conversation/talk").Bridge["onTalk"];
			onConnection(listener: (connected: boolean) => void): void;
			note(
				owner: string,
				edit?: { revision: number; body: string },
			): Promise<{ revision: number; body: string }>;
			nodeDraft(draft: {
				edit: string;
				request: string;
				text: string;
			}): Promise<void>;
			checkpoint(id: number, draft: Draft | null): Promise<boolean>;
			onChange(listener: (sequence: number) => void): void;
			snapshot(): Promise<Snapshot | undefined>;
			list(): Promise<
				| (Snapshot & {
						layout: Layout | null;
						drafts: Draft[];
						starts?: [string, string, string][];
				  })
				| undefined
			>;
			conversation(request: Request & { page: number | null }): Promise<Reply>;
			remember(layout: Layout): Promise<void>;
			change(request: Change & { treeVersion: number }): Promise<Result>;
			create(
				request: Creation & { treeVersion: number },
			): Promise<Result<{ page: Page }>>;
			save(page: Page): Promise<Receipt>;
			onClose(drain: (switching?: boolean) => Promise<boolean>): void;
		};
	}
}

type Paint = (mode?: "commit") => void;
class Desktop {
	readonly starts = new Map<string, NodeDraft>();
	windows: Workspace[] = [];
	pages: Page[] = [];
	loaded = false;
	error?: "open" | "layout" | "refresh";
	operation?: Action["kind"];
	notice?: { kind: Action["kind"]; stale: boolean; retry?: Command };
	treeVersion = 0;
	revisions = new Map<number, number>();
	readonly resets = new Map<number, number>();
	connected = true;
	sequence = -1;
	wanted = -1;
	timer?: number;
	reading?: Promise<void>;
	delay = 100;
	undo: number | null = null;
	moving?: Promise<void>;
	closing = false;
	generation = 0;
	replacing: readonly number[] = [];
	reviews: Record<number, Review> = {};
	proposals: Record<number, string[]> = {};
	lockedTitles = new Set<number>();
	conversations: Conversation[] = [];
	readonly conversationNumbers = new Map<string, number>();
	working = false;
}
export class Workspace {
	beginning(key: string) {
		let draft = this.data.starts.get(key);
		if (!draft) {
			draft = new NodeDraft(key, () => this.render());
			this.data.starts.set(key, draft);
		}
		return draft;
	}
	async createChat(node: number, rig: string) {
		if (!this.canManage || this.active?.id !== node) return;

		this.run(async () => {
			if (this.dirty && !(await this.drafts.flush())) return;
			try {
				await window.pages.organize({ action: "create", rig, node });
				const snapshot = await window.pages.snapshot();
				if (snapshot) this.accept(snapshot);
			} catch {
				return;
			}
		});
		await this.data.moving;
		if (!this.conversations.some((r) => r.key === rig)) return;
		this.panel(node, rig);
		return rig;
	}
	async launch(
		page: number,
		request: import("./nodes/NodePage").Start,
		check: boolean,
	): Promise<import("./nodes/NodePage").Result> {
		const { key, text, acknowledged } = request;
		if (!this.canManage)
			return check
				? null
				: { refused: "Wait for Rig to save this node before sending." };
		const pending = this.conversations
			.filter((row) => !row.bound && !row.ready && row.nodes.includes(page))
			.map((row) => row.key);
		if (!check && pending.length && pending.join() !== acknowledged.join())
			return { pending };
		const draft = this.beginning(key);
		if (!(await draft.flush()))
			return {
				refused: "Couldn't save this draft. Your words are still here.",
			};
		const reply = await this.conversation(
			page,
			check
				? { action: "list" }
				: {
						action: "write",
						key,
						edit: draft.revision,
						text,
						acknowledged,
						choice: request.choice,
					},
		);
		const row = reply?.rows?.find((r) => r.key === key);

		if (row?.bound)
			return {
				started: {
					kind: "conversation",
					id: key,
					name: row.name ?? (row.provider === "claude" ? "Claude" : "Codex"),
				},
			};
		if (!reply || (check && !reply.rows) || reply.interrupted) return null;
		return {
			refused:
				reply.message ||
				(row
					? "Start unconfirmed. Check the conversation before starting another."
					: "No launch found. Check before sending again."),
		};
	}
	private data: Desktop;
	get pages() {
		return this.data.pages;
	}
	get loaded() {
		return this.data.loaded;
	}
	get operation() {
		return this.data.operation;
	}
	get notice() {
		return this.data.notice;
	}
	get treeVersion() {
		return this.data.treeVersion;
	}
	get resets() {
		return this.data.resets;
	}
	get undo() {
		return this.data.undo;
	}
	get closing() {
		return this.data.closing;
	}
	get reviews() {
		return this.data.reviews;
	}
	async saveBeforeReading() {
		return this.canManage && (!this.dirty || (await this.drafts.flush()));
	}
	get proposals() {
		return this.data.proposals;
	}
	get lockedTitles() {
		return this.data.lockedTitles;
	}
	get conversations() {
		return this.data.conversations;
	}
	get conversationNumbers() {
		return this.data.conversationNumbers;
	}
	get working() {
		return this.data.working;
	}
	private render(mode?: "commit") {
		for (const w of this.data.windows) {
			// Restored tabs, Back and close fallbacks can bypass openChat.
			if (mode === "commit" && w.navigation.middle) {
				const row = w.conversations.find((r) => r.key === w.navigation.middle);
				const home = row && w.availableHome(row);
				if (home !== undefined) w.navigation.followHome(home);
			}
			w.paint(mode);
		}
	}
	get second() {
		return this.data.windows[1] as Workspace | undefined;
	}
	get primary() {
		return this.data.windows[0];
	}
	private bridge = window.pages;
	attach(paint: Paint, bridge: Window["pages"]) {
		this.bridge = bridge;
		this.paint = paint;
		paint();
	}
	newWindow() {
		if (this.second || !this.canNavigate) return;
		const other = new Workspace(() => {}, this);
		other.current =
			other.spaces.find((s) => s.choice !== this.current.choice) ??
			other.spaces[0];
		this.run(async () => {
			await this.remember();
		});
	}
	single() {
		if (!this.canNavigate || !this.second) return;
		this.data.windows.pop();
		for (const { view } of this.primary.spaces) view.pair();
		this.primary.run(async () => {
			await this.primary.remember();
		});
	}

	readonly see: See;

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
					pilot: r.pilot,
					bound: r.bound || !!r.ready,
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
					nodes: [...new Set(r.home ? [r.home, ...r.nodes] : r.nodes)].map(
						(id) => [{ id: String(id), name: titles.get(String(id)) ?? "" }],
					),
				};
			}),
			tree,
			this.spaces.map((s) => s.choice),
			this.see.snapshot?.pilotChanges,
			this.see.snapshot?.messages,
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
		const { ids: nodes, pilotChanges, messages } = this.scope;
		const inside = (r: { id: string }) => ids.has(r.id);
		const visible = (row: (typeof snapshot.rows)[number]) =>
			inside(row) ||
			(!!snapshot.launching?.[row.id] &&
				row.nodes.some((path) => nodes.has(path.at(-1)?.id ?? "")));
		return {
			...snapshot,
			checkedIds,
			checked: checkedIds.length,
			total: members.filter((r) => r.bound).length,
			rows: snapshot.rows.filter(visible).map((r) => ({
				...r,
				nodes: r.nodes.filter((path) => nodes.has(path.at(-1)?.id ?? "")),
			})),
			terminal: snapshot.terminal.filter(inside),
			failed: snapshot.failed.filter(inside),
			issues: snapshot.issues?.filter(inside),
			pilotChanges,
			messages,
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
		let first: Navigation | undefined;
		for (const w of this.data.windows) {
			const existing = w.spaces.find((s) => s.choice.id === c.id);
			if (remove) {
				if (w.current === existing) w.switchSpace("All");
				w.spaces = w.spaces.filter((s) => s !== existing);
				if (w.previous === c.id) w.previous = undefined;
			} else if (existing) existing.choice = c;
			else {
				const view = new Navigation(() => this.pages);
				view.visit("dashboard");
				first?.pair(view);
				first = view;
				w.spaces.push({ choice: c, view });
			}
		}
		if (!remove) {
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
			if (row && linked(this, this.active.id).rows.includes(row))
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
			(r) => (r.bound || r.ready) && String(r.number) === target.id,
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
	openTarget(t: Target, mode?: OpenMode) {
		if (t.kind === "node") this.select(Number(t.id), mode === "background");
		else {
			const row = this.rowFor(t);
			if (row) this.openChat(row.key, mode);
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

	readonly journals: JournalSettings;
	readonly drafts: Drafts;
	focusRow?: number | null;

	constructor(
		private paint: Paint,
		owner?: Workspace,
	) {
		this.data = owner?.data ?? new Desktop();
		this.data.windows.push(this);
		if (owner) {
			this.drafts = owner.drafts;
			this.journals = owner.journals;
			this.see = owner.see;
			this.spaces = owner.spaces.map(({ choice, view }) => {
				const other = new Navigation(() => this.pages);
				other.visit("dashboard");
				view.pair(other);
				return { choice, view: other };
			});
			this.current = this.spaces[0];
			return;
		}
		this.journals = new JournalSettings(
			() => this.render(),
			() => this.closing,
		);
		this.drafts = new Drafts(
			() => {
				this.data.generation++;
				this.schedule();
				this.render();
			},
			(id, revision, adopted) => {
				if (adopted) this.resetEditor(id);
				this.data.pages = this.pages.map((page) =>
					page.id === id ? { ...page, revision } : page,
				);
				this.data.revisions.set(id, revision);
			},
			() => !this.data.moving,
		);

		this.see = new See(
			window.pages,
			() => this.render(),
			(key) =>
				Array.from(this.data.starts.values()).some(
					(d) => d.key === key && d.busy,
				),
		);
		replies.subscribe(() => this.render());
		window.pages.onConnection((connected) => {
			if (this.data.connected === connected) return;
			this.data.connected = connected;
			if (connected) refreshModels();
			this.see.connect(connected);
			this.data.generation++;
			this.drafts.offline = true;
			if (connected && !this.loaded && !this.busy) this.run(() => this.open());
			else this.schedule();
			this.render();
		});
		window.pages.onChange((sequence) => {
			this.data.wanted = Math.max(this.data.wanted, sequence);
			this.schedule();
		});
		window.pages.onClose(async (switching) => {
			// Until list and layout load, no editor can have accepted input.
			// Closing cancels startup and leaves the last saved view intact.
			if (!this.loaded) {
				this.data.closing = true;
				return true;
			}
			for (const w of this.data.windows) w.navigation.place = w.capture();
			const savedReplies = replies.close();
			const inFlight = this.data.moving;
			const start = Array.from(this.data.starts.values()).find(
				(d) => d.busy,
			)?.busy;
			this.data.generation++;
			this.data.closing = true;
			this.render();
			await inFlight;
			const launched = await start;
			const [startsSaved, pagesSaved, repliesSaved, settingsSaved] =
				await Promise.all([
					Promise.all(Array.from(this.data.starts.values(), (d) => d.flush())),
					this.drafts.flush(),
					savedReplies,
					this.journals.drain(),
				]);
			if (
				startsSaved.every(Boolean) &&
				(!start || (launched && "started" in launched)) &&
				settingsSaved &&
				repliesSaved &&
				!(inFlight && (this.failure || this.notice)) &&
				(pagesSaved || (switching && (await this.drafts.preserveOffline())))
			) {
				if (await this.remember()) return true;
			}
			replies.resume();
			this.data.closing = false;
			this.schedule();
			this.render();
			return false;
		});
		this.run(() => this.open());
	}
	private get synchronized() {
		return !this.drafts.offline && this.data.sequence >= this.data.wanted;
	}
	private schedule(delay = 0) {
		if (
			!this.loaded ||
			!this.data.connected ||
			this.busy ||
			this.drafts.saving ||
			this.data.reading ||
			this.data.timer !== undefined ||
			this.synchronized
		)
			return;
		this.data.timer = window.setTimeout(() => {
			this.data.timer = undefined;
			if (
				this.busy ||
				this.drafts.saving ||
				!this.data.connected ||
				this.synchronized
			)
				return;
			this.data.reading = this.refresh().finally(() => {
				this.data.reading = undefined;
				this.schedule(this.data.delay);
			});
		}, delay);
	}
	private async refresh() {
		const generation = this.data.generation;
		const snapshot = await window.pages.snapshot().catch(() => undefined);
		if (this.busy || this.drafts.saving || generation !== this.data.generation)
			return;
		if (snapshot && snapshot.sequence >= this.data.wanted) {
			this.accept(snapshot);
			this.render("commit");
			this.data.delay = 100;
		} else this.data.delay = Math.min(2000, this.data.delay * 2);
	}
	private accept(snapshot: Snapshot) {
		this.data.sequence = snapshot.sequence;
		this.data.reviews = snapshot.reviews ?? {};
		this.data.proposals = snapshot.proposals ?? {};
		this.data.lockedTitles = new Set(snapshot.lockedTitles);
		this.setRows(snapshot.rows);
		this.apply(snapshot.tree);
		if (this.data.connected && this.drafts.offline) {
			this.drafts.offline = false;
			if (this.drafts.waiting) void this.drafts.flush();
		}
		if (this.data.error === "refresh") this.data.error = undefined;
	}
	private async reload(discard?: number) {
		await this.data.reading;
		const snapshot = await window.pages.snapshot().catch(() => undefined);
		if (
			!snapshot ||
			snapshot.sequence < Math.max(this.data.wanted, this.data.sequence)
		) {
			this.data.error = "refresh";
			return false;
		}
		if (discard !== undefined) this.release(discard);
		this.accept(snapshot);
		return true;
	}
	capture: () => { tree: number; focus?: string } = () => ({ tree: 0 });
	private async remember() {
		try {
			const [first, second] = await Promise.all(
				this.data.windows.map(async (w) => {
					if (!this.closing) w.navigation.place = w.capture();
					return {
						currentSpace: w.current.choice.id,
						views: await Promise.all(
							w.spaces.map((s) => s.view.snapshot(s.view.place)),
						),
					};
				}),
			);
			const [all, ...rest] = this.primary.spaces;
			await window.pages.remember({
				...first.views[0],
				choice: all.choice,
				spaces: rest.map(({ choice }, i) => ({
					choice,
					view: first.views[i + 1],
				})),
				currentSpace: first.currentSpace,
				second,
			});
			this.data.error = undefined;
			return true;
		} catch {
			this.data.error = "layout";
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
		return !!this.data.moving || this.closing;
	}
	get canNavigate() {
		return this.loaded && !this.busy;
	}
	get canManage() {
		return this.canNavigate && !this.drafts.offline && !this.failure;
	}
	get failure() {
		for (const d of this.data.starts.values())
			if (d.failed) return "startDraft";
		if (this.drafts.copyErrors.size) return "checkpoint";
		return this.drafts.failed.size
			? "save"
			: replies.failed
				? "reply"
				: (this.data.error ??
					(this.drafts.conflicts.size ? "conflict" : undefined));
	}
	// Serialize navigation while Core works. Text stays writable unless that
	// operation can remove or replace this particular draft.

	frozen(id: number) {
		return this.closing || this.data.replacing.includes(id);
	}
	edit(id: number, change: Partial<Pick<Page, "title" | "body">>) {
		const active = this.pages.find((p) => p.id === id);
		if (!active || this.frozen(id)) return;
		const page = { ...active, ...change };
		this.data.pages = this.pages.map((p) => (p.id === id ? page : p));
		this.drafts.edit(page);
		this.render();
	}
	dismissNotice() {
		this.data.notice = undefined;
		this.render();
	}
	retry() {
		if (this.busy || !this.failure) return;
		if (this.failure === "save" || this.failure === "checkpoint")
			this.drafts.retry();
		else if (this.failure === "startDraft") {
			for (const d of this.data.starts.values()) void d.flush();
		} else if (this.failure === "reply") replies.retry();
		else if (this.data.error === "refresh")
			this.run(async () => {
				await this.drafts.flush();
				await this.reload();
			});
		else if (this.data.error === "open") this.run(() => this.open());
		else if (this.data.error === "layout")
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
	// An outside Home is a visit, just like opening an outside node from search.
	// It doesn't change space membership. Only a missing Home permits a standalone chat.
	availableHome(row: Conversation) {
		return row.home !== undefined && this.pages.some((p) => p.id === row.home)
			? row.home
			: undefined;
	}
	departure?: { key: string; visit: number };
	openChat(
		key: string,
		mode?: OpenMode,
		{
			fallbackPanel,
			journal,
			transfer,
			visit,
		}: {
			fallbackPanel?: number | null;
			journal?: boolean;
			transfer?: { turn?: string; item?: string; card?: string };
			visit?: number;
		} = {},
	) {
		if (!this.canNavigate) return;
		const row = this.conversations.find((r) => r.key === key);
		if (!row || !(row.bound || row.ready)) return;
		const nav = this.navigation;
		const home = mode === "background" ? undefined : this.availableHome(row);
		if (transfer) {
			const { turn, item, card } = transfer;
			if (turn)
				nav.transfers.set(key, {
					destination: home ?? "middle",
					turn,
					item,
					card,
				});
			else nav.transfers.delete(key);
		}
		this.departure = visit === undefined ? undefined : { key, visit };
		if (home !== undefined) {
			nav.visit(home);
			return this.panel(home, key, journal || visit !== undefined);
		}
		if (!mode && row.home === undefined && fallbackPanel !== undefined)
			return this.panel(fallbackPanel, key, journal);
		if (journal || visit !== undefined) nav.journals.add(key);
		else if (transfer) nav.journals.delete(key);
		if (mode === "background") nav.open(`chat:${key}`);
		else nav.visit(`chat:${key}`);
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
	readonly previewReloads = new Map<string, () => void>();
	preview(file: string, background = false) {
		if (!this.canNavigate) return;
		this.previewReloads.get(file)?.();
		if (background) this.navigation.open(`file:${file}`);
		else this.navigation.visit(`file:${file}`);
		this.render("commit");
	}
	selectTab(tab: Tab) {
		if (typeof tab === "number") this.select(tab);
		else if (tab.startsWith("file:")) this.preview(tab.slice(5));
		else if (this.canNavigate) {
			this.navigation.visit(tab);
			this.render("commit");
		}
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
		await this.data.moving;
		return confirmed;
	}
	private resetEditor(id: number) {
		this.resets.set(id, (this.resets.get(id) ?? 0) + 1);
	}
	private release(id: number) {
		this.drafts.remove(id);
		this.resetEditor(id);
		this.data.revisions.delete(id);
	}
	private apply(tree: Tree, action?: Change) {
		const previous = this.data.windows.map((w) => ({
			w,
			selected: w.active?.id,
			order: [...indexTree(this.pages, w.collapsed).visible()],
		}));
		this.data.treeVersion = tree.treeVersion;
		this.data.undo = tree.undo;
		this.drafts.reconcile(tree.pages);
		this.data.pages = tree.pages.map((page) => {
			const draft = this.drafts.get(page.id);
			if (draft) return { ...draft, parent: page.parent };
			const prior = this.data.revisions.get(page.id);
			if (prior !== undefined && prior !== page.revision)
				this.resetEditor(page.id);
			this.data.revisions.set(page.id, page.revision);
			return page;
		});
		for (const { w, selected, order } of previous)
			w.reconcileView(selected, order, w === this ? action : undefined);
	}
	private reconcileView(
		selected: number | undefined,
		order: number[],
		action?: Change,
	) {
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
			if (
				view !== this.navigation &&
				typeof view.selected === "number" &&
				!view.active
			)
				view.visit("dashboard");
			view.prune();
		}
		if (action?.kind === "restore") this.navigation.visit(action.id);
		if (this.active) this.navigation.reveal(this.active.id);
		if (action) {
			this.focusRow =
				action.kind === "move" ? action.roots[0] : (this.active?.id ?? null);
			if (this.focusRow !== null) this.navigation.reveal(this.focusRow);
		}
	}

	private setRows(rows: Conversation[]) {
		this.data.conversations = rows;
		for (const row of rows) {
			if (row.number !== null)
				this.conversationNumbers.set(row.key, row.number);
			if (row.ready) {
				const draft = this.beginning(row.key);
				draft.choice ??= draftChoice(
					row.key,
					draft.text && draft.revision === row.key ? row.ready : undefined,
				);
				if (draft.choice) row.provider = draft.choice.provider;
			}
			if (row.beginning !== undefined) this.data.starts.delete(row.key);
		}
	}

	async conversation(page: number | null, request: Request) {
		if (
			!this.canManage ||
			(request.action !== "write" &&
				request.action !== "list" &&
				(this.active?.id ?? null) !== page)
		)
			return;
		let reply: Reply | undefined;
		this.data.working = true;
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
				reply = await this.bridge.conversation({ ...request, page });
				if (reply.rows) this.setRows(reply.rows);
			} catch {
				reply = {
					interrupted: true,
					message: "Operation interrupted. Refresh the list before continuing.",
				};
			} finally {
				this.data.working = false;
			}
		});
		await this.data.moving;
		return reply;
	}
	private run(task: () => Promise<void>, replacing: readonly number[] = []) {
		this.data.replacing = replacing;
		this.data.generation++;
		this.data.moving = task().finally(() => {
			this.data.replacing = [];
			this.data.operation = undefined;
			this.data.moving = undefined;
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
						this.data.error = "open";
						this.render();
					}
				}, 4000);
				return;
			}
			for (const [revision, key, text] of result.starts ?? [])
				Object.assign(this.beginning(key), { revision, text });
			this.drafts.restore(result.drafts);
			this.drafts.offline = true;
			this.accept(result);
			const layout = result.layout;
			if (layout?.choice) this.spaces[0].choice = layout.choice;
			const machines = window.pages.machines?.();
			if (machines && machines.active !== "Local")
				this.spaces[0].choice = {
					...this.spaces[0].choice,
					name: `All on ${machines.active}`,
				};
			await this.navigation.load(
				layout,
				(machines?.choices.length ?? 0) > 1 ||
					!!layout?.spaces?.length ||
					!!layout?.second,
			);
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
				if (rail.folded)
					rail.folded = rail.folded.map((i) => (i === 4 ? 4 : i + 1));
				if (rail.full !== undefined) rail.full++;
				if (rail.sizes) rail.sizes.unshift(75);
			}
			if (layout?.second) {
				const other = new Workspace(() => {}, this);
				const { views, currentSpace } = layout.second;
				for (const [i, s] of other.spaces.entries()) {
					await s.view.load(views[i], true);
					this.spaces[i].view.pair(s.view);
				}

				other.current =
					other.spaces.find((s) => s.choice.id === currentSpace) ??
					other.spaces[0];
			}
			this.data.loaded = true;
			this.data.error = undefined;
		} catch {
			if (!this.closing) this.data.error = "open";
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
				this.data.notice = undefined;
				if (command.treeVersion !== this.treeVersion) {
					this.data.notice = { kind: command.kind, stale: true };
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
		this.data.operation = kind;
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
			this.data.notice = { kind, stale: true };
		} catch {
			this.data.notice = {
				kind,
				stale: false,
				retry: copy ? undefined : command,
			};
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
			if ((previous || this.data.error === "refresh") && !(await this.reload()))
				return;
			const { title, body } = copy;
			// A lost receipt must not turn a second explicit Keep into another insert.
			const token =
				previous?.title === title && previous.body === body && !previous.changed
					? previous.token
					: crypto.randomUUID();
			if (!(await this.drafts.prepareCopy(id, { token, title, body }))) return;
			this.data.notice = undefined;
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
