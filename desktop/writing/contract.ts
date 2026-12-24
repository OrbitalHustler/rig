export type Mode = "Now" | "When it has time";
export type Attempt = {
	id: string;
	text: string;
	mode: Mode;
	state:
		| "Sending…"
		| "Queued"
		| "Checking…"
		| "Not sent"
		| "This may not have arrived";
	removing?: boolean;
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
	draft: string;
	attempts: Attempt[];
	requests: Request[];
	// Running turn or the interrupted turn with a queue ready to resume.
	work: { kind: "running" | "stopping" | "stopped"; turn: string } | null;
	warning?: string;
	act: (conversation: string, action: Action) => void;
};
