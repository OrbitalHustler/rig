import type { Message } from "../writing/generated";
import type { Action, Conversation, Dashboard } from "./generated";

export type { Conversation, Dashboard as Snapshot, NodeRef } from "./generated";
export type Section = Exclude<Dashboard["rows"][number]["section"], "Member">;
export type Target = {
	kind: "conversation" | "node";
	id: string;
	name: string;
};
export type OpenMode = "middle" | "background";
export type Navigate = (target: Target, mode?: OpenMode) => void;

export function openMode(e: React.MouseEvent): OpenMode | undefined {
	if (e.ctrlKey || e.metaKey) return "background";
	if (e.altKey) return "middle";
}
export type Click = {
	id: string;
	turn: string;
	history: string;
	action: Action;
};
export type Cut = Conversation & { turn: string; history: string };
export type DashboardProps = {
	snapshot:
		| (Dashboard & { pilotChanges?: PilotChange[]; messages?: Message[] })
		| null;
	people?: Conversation[];
	space?: string;
	resume?: (row: Cut) => Promise<string | undefined>;
	checkLaunch?: () => void;
	connected: boolean;
	hasIssues?: boolean;
	now: number;
	open: Navigate;
	requests?: (id: string) => React.ReactNode;
	pausedGoal?: (id: string) => React.ReactNode;
	act: (click: Click) => Promise<"applied" | "stale" | "failed" | "unknown">;
};

// The admitted window receives the generated projection plus the IDs needed
// for quiet rows in All and page panels. Conversation IDs are decimal Rig numbers.
export type PilotChange = {
	request: string;
	worker: Pick<Conversation, "id" | "name">;
	current: Pick<Conversation, "id" | "name">;
	proposed: Pick<Conversation, "id" | "name">;
	why: string;
};
export type SummaryLine = { turn: string; at: number; text: string };
export type Handover = {
	partial: boolean;
	outcome: SummaryLine;
	needs?: SummaryLine;
	next: SummaryLine;
};
export type ReaderStatus = {
	enabled: boolean;
	calls: number;
	delivered: number;
	input: number;
	cached: number;
	output: number;
	unknown: number;
	pending?: string[];
	incomplete?: string[];
	lines: Record<string, Handover>;
};
export type PendingWait = {
	request: string;
	deadline: number | null;
	ready: boolean;
	claimed: boolean;
};
export type DashboardSnapshot = Dashboard & {
	waits?: Record<string, PendingWait>;
	workspaces?: import("../folders").Folder[];
	pilotChanges?: PilotChange[];
	messages?: Message[];
	checkedIds: string[];
	launching?: Record<string, string>;
	reader?: ReaderStatus;
	settled?: Record<string, number | null>;
	lastTurns?: Record<string, { at: number | null; reply: string | null }>;
	formerNodes?: { id: number; title: string; parent: number | null }[];
	wakesPaused: boolean;
	pausedGoals?: Record<
		string,
		{ rig: string; goal: string; objective: string }
	>;
	issues?: import("../writing/generated").DeliveryIssue[];
	putAwayUndo: Click[];
};

export type SeeEvent = {
	history: string;
	at: number; // Unix seconds
	actor: "Rig" | "You";
	position?: number;
	event:
		| "Finished"
		| "Failed"
		| "Goal stalled"
		| "Usage limited"
		| "Interrupted"
		| "Cut"
		| "Resumed"
		| "Done"
		| "Undone"
		| "Goal";
	message?: string | null;
	turn: string | null;
	previous?: string;
};

// window.pages. Subscribe before reading and reread after a lost reply.
// An unavailable read resolves to undefined. Never replay a click.
export type SeeBridge = {
	dashboard(): Promise<DashboardSnapshot | undefined>;
	onDashboard(dirty: () => void): () => void;
	dashboardAction: DashboardProps["act"];
	pilotChange(
		request: string,
		accept: boolean,
	): Promise<"applied" | "stale" | "unknown" | "failed" | { error: string }>;
	summaries(enabled: boolean): Promise<"applied" | "unknown" | "failed">;
	pauseWakes(paused: boolean): Promise<"applied" | "failed" | "unknown">;
	seeHistory(id: string): Promise<SeeEvent[] | undefined>; // newest first
};
