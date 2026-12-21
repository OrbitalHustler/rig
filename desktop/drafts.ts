import type { Page } from "./workspace";

export type SaveFailure = "notDispatched" | "rejected" | "unknown";
export type Receipt =
	| SaveFailure
	| { status: "saved"; revision: number; adopted?: true }
	| { status: "conflict"; page: Page | null };

// Edits replace the queued text. Only a receipt may advance its base revision.
export class Drafts {
	private pending = new Map<number, Page>();
	readonly failed = new Map<number, SaveFailure>();
	readonly conflicts = new Map<number, Page | null>();
	private timer?: number;
	private writing?: Promise<boolean>;
	constructor(
		private render: () => void,
		private saved: (id: number, revision: number, adopted?: boolean) => void,
	) {}
	get(id: number) {
		return this.pending.get(id);
	}
	get saving() {
		return !!this.writing;
	}
	get waiting() {
		return this.pending.size > this.conflicts.size + this.failed.size;
	}
	get dirty() {
		return this.pending.size > 0;
	}
	private paused(id: number) {
		return this.failed.has(id) || this.conflicts.has(id);
	}
	edit(page: Page) {
		this.pending.delete(page.id);
		this.pending.set(page.id, page);
		if (!this.timer && !this.writing && !this.paused(page.id))
			this.timer = window.setTimeout(() => this.flush(), 300);
	}
	reconcile(pages: Page[]) {
		const remote = new Map(pages.map((p) => [p.id, p]));
		for (const [id, draft] of this.pending) {
			const page = remote.get(id);
			if (
				this.conflicts.has(id) ||
				!page ||
				(page.revision !== draft.revision &&
					(page.title !== draft.title || page.body !== draft.body))
			) {
				this.failed.delete(id);
				this.conflicts.set(id, page ?? null);
			}
		}
	}
	remove(id: number) {
		this.conflicts.delete(id);
		this.pending.delete(id);
	}
	flush() {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.writing ??= this.drain().finally(() => {
			this.writing = undefined;
			this.render();
		});
		return this.writing;
	}
	retry() {
		this.failed.clear();
		void this.flush();
		this.render();
	}
	private async drain() {
		while (true) {
			const snapshot = [...this.pending.values()].find(
				(page) => !this.paused(page.id),
			);
			if (!snapshot) return !this.dirty;
			const { id } = snapshot;
			const result = await window.pages
				.save(snapshot)
				.catch(() => "unknown" as const);
			if (typeof result === "string") this.failed.set(id, result);
			else if (result.status === "conflict")
				this.conflicts.set(id, result.page);
			else {
				const latest = this.pending.get(id);
				if (latest === snapshot) this.pending.delete(id);
				else if (latest)
					this.pending.set(id, { ...latest, revision: result.revision });
				this.saved(id, result.revision, result.adopted);
			}
			this.render();
		}
	}
}
