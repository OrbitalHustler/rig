import { writing as actWriting } from "./writing/session";
export type Draft = { text: string; warning?: string } & (
	| { state: "loading" | "blocked" }
	| { state: "editing"; error?: string }
	| { state: "sending" | "uncertain" | "queued"; client: string }
);

// One renderer session. A send outlives its panel and publishes to the
// current subscriber, even if the original page has since been closed.
export const drafts = new Map<string, Draft>();
export const loading: Draft = { text: "", state: "loading" };
const empty: Draft = { text: "", state: "editing" };
const listeners = new Set<() => void>();
export function subscribe(listener: () => void) {
	listeners.add(listener);
	const unsubscribe = actWriting.subscribe(listener);
	return () => {
		listeners.delete(listener);
		unsubscribe();
	};
}
function update(id: string, draft: Draft) {
	drafts.set(id, draft);
	for (const listener of listeners) listener();
}
export async function recover(id: string) {
	if (drafts.has(id)) return;
	update(id, loading);
	const copy = await window.pages.recoverChat(id).catch(() => undefined);
	if (copy === undefined) update(id, { state: "blocked", text: "" });
	else
		update(
			id,
			!copy ? empty : "state" in copy ? copy : { state: "uncertain", ...copy },
		);
}

export async function discard(id: string, draft: Draft) {
	if (
		drafts.get(id) !== draft ||
		draft.state !== "uncertain" ||
		!window.confirm("Discard this copy? The message may already be queued.")
	)
		return;
	const cleared = await window.pages
		.discardChat(id, draft.client, draft.text)
		.catch(() => false);
	if (drafts.get(id) === draft)
		update(
			id,
			cleared ? empty : { ...draft, warning: "Could not discard this copy." },
		);
}

export async function send(id: string, draft: Draft) {
	if (drafts.get(id) !== draft || draft.state !== "editing") return;
	const paused = failed.delete(id);
	const client = crypto.randomUUID();
	const text = draft.text;
	update(id, { state: "sending", client, text });
	const result = await window.pages
		.sendChat(id, client, text)
		.catch(() => undefined);
	// Main prepares a durable recovery copy before it can dispatch. Until
	// its reply, leave unsaved text dirty but out of the editor write loop.
	dirty.delete(id);
	const warning = result?.warning;
	if (warning) {
		dirty.add(id);
		failed.add(id);
	} else if (result?.error && !result.saved) {
		// Admission may have closed before main could prepare a record.
		dirty.add(id);
		if (paused) failed.add(id);
		else schedule();
	}
	if (result?.queued) update(id, { state: "queued", client, text, warning });
	else if (result?.error)
		update(id, { state: "editing", text, error: result.error, warning });
	else update(id, { state: "uncertain", client, text });
}

const dirty = new Set<string>();
const failed = new Set<string>();
const actions = new Set<Promise<void>>();
let writing: Promise<void> | undefined;
let timer: number | undefined;
function schedule() {
	if (!timer) timer = window.setTimeout(flush, 300);
}
function flush() {
	clearTimeout(timer);
	timer = undefined;
	writing ??= drain().finally(() => {
		writing = undefined;
	});
	return writing;
}
async function drain() {
	while (true) {
		const id = [...dirty].find(
			(key) => !failed.has(key) && drafts.get(key)?.state !== "sending",
		);
		if (!id) return;
		const revision = drafts.get(id);
		if (!revision) throw new Error("Missing reply revision");
		const saved = await window.pages
			.saveChat(id, revision.state === "queued" ? "" : revision.text)
			.catch(() => false);
		if (drafts.get(id) !== revision) continue;
		if (saved) {
			dirty.delete(id);
			if (revision.warning) update(id, { ...revision, warning: undefined });
		} else failed.add(id);
		for (const listener of listeners) listener();
	}
}
let frozen = false;
export const replies = {
	get dirty() {
		return dirty.size > 0 || actWriting.dirty;
	},
	get failures() {
		return [...failed]
			.map((id) => ({ id, text: drafts.get(id)?.text }))
			.concat(actWriting.failures);
	},
	get failed() {
		return failed.size > 0 || actWriting.failures.length > 0;
	},
	edit(id: string, text: string) {
		if (frozen) return;
		dirty.add(id);
		update(id, { state: "editing", text });
		schedule();
	},
	run(action: typeof send, id: string, draft: Draft) {
		if (frozen) return;
		const task = action(id, draft);
		actions.add(task);
		void task.finally(() => actions.delete(task));
	},
	async close() {
		frozen = true;
		const saved = actWriting.close();
		await Promise.all(actions);
		await flush();
		return (await saved) && !dirty.size;
	},
	resume() {
		actWriting.resume();
		frozen = false;
	},
	retry() {
		actWriting.retry();
		failed.clear();
		void flush();
		for (const listener of listeners) listener();
	},
};
