export type Setting = {
	version: string;
	enabled: boolean;
	off?: boolean;
	held: boolean;
	running: boolean;
	observed: number;
	attempt?: string;
};

export type Change = {
	mode: "resolve";
	version: string;
	attempt?: string;
};

function confirmChange() {
	return window.confirm(
		"Clear the uncertain review? Codex may already have charged for it. A retry can count toward your usage again.",
	);
}
// A setting belongs to the window until confirmed or acknowledged, even
// when its journal panel has gone away. Only storage owns the saved value.
export class JournalSettings {
	private pending = new Map<string, Promise<void>>();
	private failures = new Map<string, { id: string; change: Change }>();

	constructor(
		private render: () => void,
		private closing: () => boolean,
	) {}

	get failure() {
		return this.failures.values().next().value;
	}
	get saving() {
		return this.pending.size > 0;
	}
	changing(id: string) {
		return this.pending.has(id) || this.failures.has(id);
	}
	save(id: string, mode: Change["mode"], saved: Setting) {
		if (this.closing() || this.pending.has(id) || !confirmChange())
			return false;
		const change = { mode, version: saved.version, attempt: saved.attempt };
		this.failures.delete(id);
		const task = window.pages.journalAuto(id, change).then(
			() => this.finish(id),
			() => this.finish(id, change),
		);
		this.pending.set(id, task);
		this.render();
		return true;
	}
	private finish(id: string, failed?: Change) {
		this.pending.delete(id);
		if (failed) this.failures.set(id, { id, change: failed });
		this.render();
	}
	acknowledge(id: string) {
		if (this.closing()) return;
		this.failures.delete(id);
		this.render();
	}
	async drain() {
		await Promise.all(this.pending.values());
		return !this.failures.size;
	}
}
