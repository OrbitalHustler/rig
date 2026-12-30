export type Mode = "Now" | "When it has time";
export type Attempt = {
	kind: "attempt";
	atMs: number;
	id: string;
	text: string;
	mode: Mode;
	state:
		| "Delivered"
		| "Sending…"
		| "Queued"
		| "Checking…"
		| "Not sent"
		| "This may not have arrived";
	removing?: boolean;
	removable?: boolean;
	retryable?: boolean;
	warning?: string;
};
export type Request = { key: string } & (
	| { kind: "terminal" }
	| {
			kind: "command";
			command: string;
			cwd: string;
			environmentId?: string;
			reason?: string;
			networkApprovalContext?: { host: string; protocol: string };
			additionalPermissions?: unknown;
			accept: boolean;
			answering?: boolean;
	  }
);
export type Action =
	| { kind: "edit"; text: string }
	| { kind: "send"; text: string; mode: Mode; turn: string | null }
	| { kind: "stop"; turn: string }
	| { kind: "resume"; turn: string }
	| { kind: "retry" | "remove"; attempt: string }
	| { kind: "answer"; key: string; decision: "accept" | "decline" };

export type Writing = {
	started?: number | null;
	context?: [number, number] | null;
	canSteer?: boolean;
	change?: string;
	draft: string;
	canSend?: boolean;
	sending?: boolean;
	queued: number;
	requests: Request[];
	// Running turn or any stopped or cut turn, even with no queue.
	work: { kind: "running" | "stopping" | "stopped"; turn: string } | null;
	warning?: string;
	act: (conversation: string, action: Action) => void;
};
