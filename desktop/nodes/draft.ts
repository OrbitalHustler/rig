import type { Draft, Result } from "./NodePage";

// One writer across both windows. The edit ID doubles as the launch key,
// so even a surviving bridge can consume only the submitted draft.
export class NodeDraft implements Draft {
	text = "";
	key?: string;
	busy?: Promise<Result>;
	failed = false;
	private dirty = false;
	private writing?: Promise<boolean>;
	constructor(
		readonly node: number,
		readonly changed: () => void,
	) {}
	edit(text: string) {
		this.text = text;
		this.key = crypto.randomUUID();
		this.dirty = true;
		void this.flush();
	}
	flush(): Promise<boolean> {
		if (this.writing) return this.writing;
		if (!this.dirty) return Promise.resolve(true);
		this.writing = this.save();
		return this.writing;
	}
	private async save() {
		try {
			while (this.dirty && this.key) {
				const request = this.key;
				await window.pages.nodeDraft({
					node: this.node,
					request,
					text: this.text,
				});
				this.dirty = request !== this.key;
			}
			this.failed = false;
			return true;
		} catch {
			this.failed = true;
			return false;
		} finally {
			this.writing = undefined;
			this.changed();
		}
	}
}
