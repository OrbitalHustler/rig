import { historyReader } from "../conversation/talk";
import type { Action } from "./contract";
import type {
	ActReply,
	ActRequest,
	ActSnapshot,
	Message,
	Permission,
	Revision,
} from "./generated";

export type ActBridge = {
	act(id: string, request: ActRequest): Promise<ActReply | undefined>;
};

// Private to this document. Reply also transfers editor focus between windows.
export const replyFocus = Symbol();
const sessions = new Map<string, Writer>();
let frozen = false;
const listeners = new Set<() => void>();
function publish() {
	for (const fn of listeners) fn();
}
const local = {
	for(id: string) {
		let writer = sessions.get(id);
		if (!writer) {
			writer = new Writer(id);
			sessions.set(id, writer);
		}
		return writer;
	},
	subscribe(fn: () => void) {
		listeners.add(fn);
		return () => {
			listeners.delete(fn);
		};
	},
	get failures() {
		return [...sessions.values()]
			.filter((w) => w.failed)
			.map((w) => ({ id: w.id, text: w.words }));
	},
	get failed() {
		return this.failures.length > 0;
	},
	get dirty() {
		return [...sessions.values()].some((w) => w.dirty);
	},
	retry() {
		for (const w of sessions.values()) if (w.failed) void w.flush();
	},
	async close() {
		frozen = true;
		await Promise.all([...sessions.values()].map((w) => w.flush()));
		return !this.dirty;
	},
	resume() {
		frozen = false;
	},
};

declare global {
	interface Window {
		rigWriting?: typeof local;
	}
}
export const writing: typeof local =
	typeof window !== "undefined" && window.location?.protocol === "file:"
		? (window.opener?.rigWriting ?? local)
		: local;
if (typeof window !== "undefined") window.rigWriting = writing;

// The editor outlives its panel. Reads, autosaves and submission share one
// lane per conversation, including the read resolving a lost receipt.
export class Writer {
	snapshot?: ActSnapshot;
	target?: string;
	available?: boolean;
	failed = false;
	busy = false;
	warning = "";

	draft = "";
	private saved = "";
	revision?: Revision;
	private savedRevision?: Revision;
	get editingWaiting() {
		const r = this.revision;
		return (
			!!r &&
			!!this.snapshot?.messages?.some(
				(m) => m.requestId === r.request && m.text === r.before,
			)
		);
	}
	beginRevision(m: Message, focus: symbol) {
		if (!this.ready || this.revision || m.sender !== null) return;
		this.revision = { request: m.requestId, before: m.text, text: m.text };
		this.warning = "";
		this.focus = focus;
		this.schedule();
		publish();
	}
	finishRevision(focus: symbol, keep = false) {
		if (!this.revision || this.busy || frozen) return;
		if (keep)
			this.draft = [this.draft, this.revision.text]
				.filter(Boolean)
				.join("\n\n");
		this.revision = undefined;
		this.focus = focus;
		this.warning = "";
		this.schedule();
		publish();
	}
	async saveRevision() {
		const revision = this.revision;
		if (!this.ready || !revision || !this.editingWaiting) return;
		this.busy = true;
		this.warning = "";
		publish();
		// Save the recovery copy before competing with automatic delivery.
		await this.flush();
		if (!this.failed && !frozen)
			await this.enqueue(async () => {
				const reply = await this.call({ kind: "revise", revision });
				const result =
					reply?.outcome === "applied" || reply?.outcome === "rejected"
						? reply
						: await this.call({ kind: "read", client: null });
				if (result && !result.snapshot.revision) {
					this.revision = this.savedRevision = undefined;
				} else {
					this.warning =
						result?.message ??
						"Edit unconfirmed. Check the waiting words before trying again.";
				}
				this.accept(result);
			});
		this.busy = false;
		publish();
	}
	private savedTarget?: string;
	reply?: Message;
	focus?: symbol;
	selectReply(question?: Message, focus?: symbol) {
		if (this.pending || frozen || this.revision) return false;
		if (
			question &&
			this.draft &&
			this.reply &&
			this.reply.requestId !== question.requestId
		)
			return false;
		this.reply = question;
		if (!this.failed) this.warning = "";
		this.focus = focus;
		if (this.dirty) this.schedule();
		publish();
		return true;
	}
	private get draftTarget() {
		return this.draft ? this.reply?.requestId : undefined;
	}
	requests: Permission[] = [];
	private inspection?: { change: string };
	// Read details only when the open conversation changes. A slow join
	// cannot block edits or overwrite a newer snapshot.
	viewers = 0;
	disconnect() {
		this.available = false;
		this.inspect();
	}
	private inspect(snapshot?: ActSnapshot) {
		if (!snapshot?.permission) {
			this.inspection = undefined;
			this.requests = [];
			return;
		}
		const { change } = snapshot;
		if (!snapshot.current || this.inspection?.change === change) return;
		const shown = { change };
		this.inspection = shown;
		this.requests = [];
		void this.call({ kind: "inspect", change }).then((reply) => {
			if (this.inspection !== shown) return;
			const next = reply?.snapshot;
			if (reply?.outcome === "rejected") {
				this.inspection = undefined;
				void this.read();
				return;
			}
			this.requests =
				next?.change === change && next.permission && next.requests.length
					? next.requests
					: [{ kind: "terminal", key: "terminal" }];
			publish();
		});
	}
	private pending?: { client: string; text: string; reply?: Message };
	private removal?: { request: string; rejection?: string | null };
	get removalWarning() {
		const removal = this.removal;
		if (!removal) return undefined;
		if (removal.rejection) return removal.rejection;
		// Claiming a message also removes it from the list. Its absence
		// cannot confirm that a lost Remove reply was successful.
		return this.snapshot?.messages?.some((m) => m.requestId === removal.request)
			? "Couldn’t remove. The message is still waiting and may be sent."
			: "Removal unconfirmed. Check the conversation before sending again.";
	}
	private timer?: number;
	private lane = Promise.resolve();
	readonly reader: ReturnType<typeof historyReader>;
	constructor(readonly id: string) {
		this.reader = historyReader(id);
	}
	get dirty() {
		return (
			this.failed ||
			this.draft !== this.saved ||
			this.revision !== this.savedRevision ||
			this.draftTarget !== this.savedTarget ||
			!!this.pending
		);
	}
	get words() {
		return [this.pending?.text, this.draft, this.revision?.text]
			.filter(Boolean)
			.join("\n\n");
	}
	get ready() {
		return (
			!!this.snapshot &&
			!!this.available &&
			!this.busy &&
			!this.pending &&
			!frozen
		);
	}
	get sending() {
		return this.pending?.text;
	}
	private enqueue<T>(task: () => Promise<T>) {
		const result = this.lane.then(task);
		this.lane = result.then(
			() => {},
			() => {},
		);
		return result;
	}
	private async call(request: ActRequest) {
		return window.pages.act(this.id, request).catch(() => undefined);
	}
	private accept(reply?: ActReply) {
		this.available = !!reply;
		this.inspect(reply?.snapshot);
		if (reply) {
			// Only the first read initializes the editor. News never edits it.
			if (!this.snapshot) {
				this.draft = this.saved = reply.snapshot.draft;
				this.revision = this.savedRevision =
					reply.snapshot.revision ?? undefined;
				this.reply = reply.snapshot.replyTo ?? undefined;
				this.savedTarget = this.reply?.requestId;
			}
			this.snapshot = reply.snapshot;
		}
		publish();
		return reply;
	}
	private async reload(resolve = !this.busy) {
		const client = resolve ? (this.pending?.client ?? null) : null;
		const reply = await this.call({ kind: "read", client });
		if (client && reply) this.settle(reply);
		return this.accept(reply);
	}
	read() {
		return this.enqueue(() => this.reload());
	}
	private settle(reply: ActReply) {
		const pending = this.pending;
		if (!pending || reply.outcome === "unconfirmed") return;
		if (reply.outcome !== "applied") {
			this.draft = this.words;
			this.reply = pending.reply;
			this.warning = reply.message ?? "Not sent. Your message is still here.";
		} else {
			this.saved = "";
			this.savedTarget = undefined;
			this.failed = false;
			this.warning = reply.message ?? "";
		}
		this.pending = undefined;
		if (this.dirty) this.schedule();
	}
	flush() {
		clearTimeout(this.timer);
		return this.enqueue(async () => {
			if (this.busy && this.pending) return;
			if (this.pending) await this.reload();
			if (this.pending) {
				this.failed = true;
				publish();
				return;
			}
			if (!this.dirty) return;
			const text = this.draft;
			const target = this.draftTarget;
			const revision = this.revision;
			const saved = await this.call({
				kind: "edit",
				revision: revision ?? null,
				text,
				replyTo: target ?? null,
			});
			const reply = saved ?? (await this.call({ kind: "read", client: null }));
			if (
				reply?.snapshot.draft === text &&
				reply.snapshot.revision?.request === revision?.request &&
				reply.snapshot.revision?.text === revision?.text &&
				reply.snapshot.replyTo?.requestId === target
			) {
				this.saved = text;
				this.savedRevision = revision;
				this.savedTarget = target;
				// Saving the draft resolves a save error, never a rejected action.
				if (this.failed) this.warning = "";
				this.failed = false;
			} else {
				this.failed = true;
				this.warning =
					reply?.message ?? "Draft not saved. Your words are still here.";
			}
			this.accept(reply);
		});
	}
	private schedule() {
		clearTimeout(this.timer);
		this.timer = window.setTimeout(() => void this.flush(), 300);
	}
	act(
		action:
			| Action
			| { kind: "promote"; request: string; text: string }
			| { kind: "wakeNow" | "unsend"; request: string },
		shown?: string,
	) {
		if (frozen) return;
		if (action.kind === "edit") {
			if (this.revision) {
				if (this.busy) return;
				this.revision = { ...this.revision, text: action.text };
			} else this.draft = action.text;
			this.schedule();
			publish();
			return;
		}
		const s = this.snapshot;
		if (
			!s ||
			!this.ready ||
			(action.kind !== "send" && action.kind !== "unsend" && !s.current)
		)
			return;
		const change = shown ?? s.change;
		let request: ActRequest;
		switch (action.kind) {
			case "send": {
				if (this.revision) return;
				clearTimeout(this.timer);
				const client = crypto.randomUUID();
				if (action.text !== this.draft) return;
				this.pending = { client, text: action.text, reply: this.reply };

				this.draft = "";
				this.reply = undefined;
				request = {
					kind: "send",
					replyTo: this.pending.reply?.requestId ?? null,
					client,
					text: action.text,
					mode: action.mode === "Now" ? "Now" : "Later",
				};
				break;
			}
			case "stop":
				request = { kind: "stop", turn: action.turn, change };
				break;
			case "resume":
				request = {
					kind: "resume",
					turn: action.turn,
					change,
					client: crypto.randomUUID(),
				};
				break;
			case "promote":
				if (this.revision || !s.canSteer) return;
				request = { ...action, client: crypto.randomUUID() };
				break;
			case "remove": {
				const queue = s.attempts.find((a) => a.id === action.attempt)?.queue;
				if (!queue) return;
				request = { kind: "remove", attempt: action.attempt, queue };
				break;
			}
			case "retry":
				request = {
					kind: "retry",
					attempt: action.attempt,
					change,
					client: crypto.randomUUID(),
				};
				break;
			case "wakeNow":
			case "unsend":
			case "answer":
				request = action;
				break;
		}
		this.busy = true;
		this.removal = undefined;
		this.warning = "";
		publish();
		void this.enqueue(async () => {
			const result = await this.call(request);
			if (request.kind === "answer") this.inspection = undefined;
			const unknown = !result || result.outcome === "unconfirmed";
			if (request.kind === "unsend" && result?.outcome !== "applied") {
				this.removal = {
					request: request.request,
					rejection: unknown ? undefined : result.message,
				};
				if (unknown) await this.reload();
				else this.accept(result);
			} else if (unknown) {
				this.warning = result?.message ?? "Reply lost. Checking what happened…";
				publish();
				const refreshed = await this.reload(true);
				if (request.kind !== "send")
					this.warning = refreshed
						? (refreshed.message ?? "")
						: "Action unconfirmed.";
				if (this.pending) this.failed = true;
			} else {
				this.warning =
					result.message ??
					(result.outcome === "applied"
						? ""
						: "Conversation changed. Check before trying again.");
				this.settle(result);
				this.accept(result);
			}
			this.busy = false;
			publish();
		});
	}
}
