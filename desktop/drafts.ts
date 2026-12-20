import type { Page } from "./workspace";

// The latest immutable page is also its revision. Only an acknowledgement for
// that same object can remove a draft, even after its editor unmounts.
export class Drafts {
	private pending = new Map<number, Page>();
	readonly failed = new Set<number>();
	private timer?: number;
	private writing?: Promise<boolean>;
	constructor(private render: () => void) {}
	has(id: number) {
		return this.pending.has(id);
	}
	get dirty() {
		return this.pending.size > 0;
	}
	edit(page: Page) {
		// Superseded revisions go behind other pages waiting for a turn.
		this.pending.delete(page.id);
		this.pending.set(page.id, page);
		if (!this.timer && !this.writing && !this.failed.has(page.id))
			this.timer = window.setTimeout(() => this.flush(), 300);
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
				(page) => !this.failed.has(page.id),
			);
			if (!snapshot) return !this.dirty;
			try {
				await window.pages.save(snapshot);
				if (this.pending.get(snapshot.id) === snapshot)
					this.pending.delete(snapshot.id);
			} catch {
				this.failed.add(snapshot.id);
			}
			this.render();
		}
	}
}
