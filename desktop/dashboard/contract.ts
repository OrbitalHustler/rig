import type { Action, Dashboard } from "./generated";

export type { Conversation, Dashboard as Snapshot, NodeRef } from "./generated";
export type Section = Exclude<Dashboard["rows"][number]["section"], "Member">;
export type Target = {
	kind: "conversation" | "node";
	id: string;
	name: string;
};
export type Navigate = (target: Target, mode?: "middle" | "background") => void;
export type Click = {
	id: string;
	turn: string;
	history: string;
	action: Action;
};
export type DashboardProps = {
	snapshot: Dashboard | null;
	directory?: React.ReactNode;
	checkLaunch?: () => void;
	connected: boolean;
	hasIssues?: boolean;
	now: number;
	open: Navigate;
	pausedGoal?: (id: string) => React.ReactNode;
	act: (click: Click) => Promise<"applied" | "stale" | "failed" | "unknown">;
};

// The admitted window receives the generated projection plus the IDs needed
// for quiet rows in All and page panels. Conversation IDs are decimal Rig numbers.
export type DashboardSnapshot = Dashboard & {
	checkedIds: string[];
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
	event: "Interrupted" | "Cut" | "Resumed" | "Done" | "Undone" | "Goal";
	message?: string;
	turn: string;
	previous?: string;
};

// window.pages. Subscribe before reading and reread after a lost reply.
// An unavailable read resolves to undefined. Never replay a click.
export type SeeBridge = {
	dashboard(): Promise<DashboardSnapshot | undefined>;
	onDashboard(dirty: () => void): () => void;
	dashboardAction: DashboardProps["act"];
	pauseWakes(paused: boolean): Promise<"applied" | "failed" | "unknown">;
	seeHistory(id: string): Promise<SeeEvent[] | undefined>; // newest first
};
