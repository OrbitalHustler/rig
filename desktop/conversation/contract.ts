import type { Conversation, NodeRef, Target } from "../dashboard/contract";

type Link =
	| ({ kind: "conversation" } & Conversation)
	| ({ kind: "node" } & NodeRef);

export type Part =
	| { kind: "text"; text: string }
	| { kind: "image"; label: string; source?: string };

export type Message = {
	kind: "message";
	from: "user" | "agent" | Conversation;
	to?: Conversation;
	parts: Part[];
	writing?: boolean;
};

export type Step = {
	kind: "step";
	action:
		| "read"
		| "search"
		| "command"
		| "change"
		| "tool"
		| "thinking"
		| "other";
	label: string;
	state?: "running" | "completed" | "failed" | "declined";
	durationMs?: number;
	exitCode?: number;
	peer?: Conversation;
};

export type Item =
	| import("../writing/contract").Attempt
	| ({ id: string; atMs: number | null } & (
			| Message
			| Step
			| { kind: "asked"; questions: { moment: string; text: string }[] }
			| { kind: "notice"; text: string; error?: boolean }
	  ));

export type Turn = { id: string; items: Item[] };

export type ReaderProps = {
	cards?: import("../questions/contract").Cards;
	writing?: import("../writing/contract").Writing;
	conversation: Conversation;
	now: number;
	turns: Turn[];
	earlier?: () => void;
	open: (target: Target) => void;
	links: Partial<Record<string, Link>>;
	detail: (turn: string, item: string) => Promise<Part[]>;
};
