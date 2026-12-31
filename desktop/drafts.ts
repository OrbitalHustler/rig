import type { Page } from "./workspace";

export type SaveFailure = "notDispatched" | "rejected" | "unknown";
export type Receipt =
	| SaveFailure
	| "disconnected"
	| { status: "saved"; revision: number; adopted?: true }
	| { status: "conflict"; page: Page | null };

type Text = Pick<Page, "title" | "body">;
export type Draft = {
	latest: Page;
	submitted?: Text;
	pause?: "review" | SaveFailure;
	copy?: Text & { token: string; changed?: true };
};

function same(a: Text, b: Text) {
	return a.title === b.title && a.body === b.body;
}

export class Drafts {
	private pending = new Map<number, Draft>();
	readonly failed = new Map<number, SaveFailure>();
	readonly conflicts = new Map<number, Page | null>();
	private timer?: number;
	private writing = new Map<number, Promise<void>>();
	private deadlines = new Map<number, number>();
	private onDisk = new Set<number>();
	private checkpoints = new Map<number, Promise<boolean>>();
	readonly copyErrors = new Set<number>();
	offline = false;

	constructor(
		private render: () => void,
		private saved: (id: number, revision: number, adopted?: boolean) => void,
		private canAutosave = () => true,
	) {}

	get(id: number) {
		return this.pending.get(id)?.latest;
	}
	copy(id: number) {
		return this.pending.get(id)?.copy;
	}
	get saving() {
		return this.writing.size > 0;
	}
	get waiting() {
		return this.pending.size > this.conflicts.size + this.failed.size;
	}
	get dirty() {
		return this.pending.size > 0 || this.copyErrors.size > 0;
	}

	restore(records: Draft[]) {
		for (const record of records) {
			const id = record.latest.id;
			this.pending.set(id, record);
			this.onDisk.add(id);
			if (record.pause === "review") this.conflicts.set(id, null);
			else if (record.pause) this.failed.set(id, record.pause);
		}
	}
	private cancel(id: number) {
		clearTimeout(this.deadlines.get(id));
		this.deadlines.delete(id);
	}
	// Main applies changes synchronously in IPC order. Only the newest
	// receipt for this page can mark its recovery copy up to date.
	private checkpoint(id: number) {
		this.cancel(id);
		const draft = this.pending.get(id) ?? null;
		this.onDisk.add(id);
		const result = window.pages.checkpoint(id, draft).catch(() => false);
		this.checkpoints.set(id, result);
		void result.then((ok) => {
			if (this.checkpoints.get(id) !== result) return;
			this.checkpoints.delete(id);
			if (ok && !draft) this.onDisk.delete(id);
			if (!ok) this.copyErrors.add(id);
			else if (!this.copyErrors.delete(id)) return;
			this.render();
		});
		return result;
	}
	async preserveOffline() {
		if (!this.offline) return false;
		const saved = await Promise.all(
			[...this.pending.keys()].map((id) => this.checkpoint(id)),
		);
		return saved.every(Boolean) && !this.copyErrors.size;
	}
	async prepareCopy(id: number, copy: Draft["copy"]) {
		const draft = this.pending.get(id);
		if (!draft || !copy) return false;
		draft.copy = copy;
		return this.checkpoint(id);
	}
	edit(page: Page) {
		const draft = this.pending.get(page.id) ?? { latest: page };
		draft.latest = page;
		this.pending.set(page.id, draft);
		if (
			!this.timer &&
			!this.writing.has(page.id) &&
			!draft.pause &&
			!this.offline
		)
			this.timer = window.setTimeout(() => {
				this.timer = undefined;
				if (this.canAutosave()) void this.flush();
			}, 300);
		// A fast save cancels this. Continuous typing cannot postpone it.
		if (!this.deadlines.has(page.id))
			this.deadlines.set(
				page.id,
				window.setTimeout(() => this.checkpoint(page.id), 1000),
			);
	}

	private review(id: number, draft: Draft, remote: Page | null) {
		this.failed.delete(id);
		this.conflicts.set(id, remote);
		if (draft.pause === "review") return;
		draft.pause = "review";
		void this.checkpoint(id);
	}

	// A restart and a dropped connection both begin with a committed snapshot.
	reconcile(pages: Page[]) {
		const remote = new Map(pages.map((p) => [p.id, p]));
		for (const [id, draft] of this.pending) {
			const page = remote.get(id);
			const { latest, submitted } = draft;
			if (draft.pause === "review") this.conflicts.set(id, page ?? null);
			else if (draft.pause) continue;
			else if (!page) this.review(id, draft, null);
			else if (same(page, latest)) {
				this.remove(id);
				this.saved(id, page.revision, page.revision !== latest.revision);
			} else if (page.revision === latest.revision) {
				delete draft.submitted;
			} else if (
				submitted &&
				page.revision === latest.revision + 1 &&
				same(page, submitted)
			) {
				draft.latest = { ...latest, revision: page.revision };
				delete draft.submitted;
				this.saved(id, page.revision);
			} else this.review(id, draft, page);
		}
	}
	remove(id: number) {
		this.cancel(id);
		this.failed.delete(id);
		this.conflicts.delete(id);
		this.pending.delete(id);
		if (this.onDisk.has(id)) void this.checkpoint(id);
	}
	async flush() {
		clearTimeout(this.timer);
		this.timer = undefined;
		for (const [id, draft] of this.pending) {
			if (this.offline || draft.pause || this.writing.has(id)) continue;
			this.writing.set(
				id,
				this.drain(id, draft).finally(() => {
					this.writing.delete(id);
					this.render();
				}),
			);
		}
		await Promise.all(this.writing.values());
		await Promise.all(this.checkpoints.values());
		return !this.dirty;
	}
	retry() {
		const ids = this.copyErrors.size ? this.copyErrors : this.failed.keys();
		for (const id of ids) {
			const draft = this.pending.get(id);
			if (this.copyErrors.has(id) && draft?.pause !== "notDispatched") {
				void this.checkpoint(id);
				continue;
			}
			this.failed.delete(id);
			if (draft) delete draft.pause;
		}
		void this.flush();
		this.render();
	}
	private async drain(id: number, draft: Draft) {
		while (!this.offline && !draft.pause && this.pending.has(id)) {
			const snapshot = draft.latest;
			draft.submitted = { title: snapshot.title, body: snapshot.body };
			if (this.onDisk.has(id) && !(await this.checkpoint(id))) {
				// A later recovery copy can succeed without resuming this save.
				draft.pause = "notDispatched";
				this.failed.set(id, draft.pause);
				return;
			}
			if (this.offline) return;
			const result = await window.pages
				.save(snapshot)
				.catch(() => "unknown" as const);
			if (result === "disconnected") {
				this.offline = true;
				return;
			}
			if (typeof result === "string") {
				this.failed.set(id, result);
				draft.pause = result;
				await this.checkpoint(id);
			} else if (result.status === "conflict") {
				this.review(id, draft, result.page);
			} else {
				if (draft.latest === snapshot) this.remove(id);
				else {
					draft.latest = { ...draft.latest, revision: result.revision };
					delete draft.submitted;
				}
				this.saved(id, result.revision, result.adopted);
			}
			this.render();
		}
	}
}
