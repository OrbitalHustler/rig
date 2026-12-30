import type { Choice } from "./Models";
import type { Draft, Result, Start } from "./NodePage";

// One writer across both windows. The creation key stays fixed. Only the
// matching edit can be consumed by a surviving launch bridge.
export class NodeDraft implements Draft {
	text = "";
	revision = "";
	choice?: Choice;
	error?: string;
	uncertain?: Start;
	pending?: string[];
	busy?: Promise<Result>;
	failed = false;
	private dirty = false;
	private writing?: Promise<boolean>;
	constructor(
		readonly key: string,
		readonly changed: () => void,
	) {}
	edit(text: string) {
		this.text = text;
		this.revision = crypto.randomUUID();
		this.pending = undefined;
		this.error = undefined;
		this.changed();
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
			while (this.dirty) {
				const edit = this.revision;
				await window.pages.nodeDraft({
					edit,
					request: this.key,
					text: this.text,
				});
				this.dirty = edit !== this.revision;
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
