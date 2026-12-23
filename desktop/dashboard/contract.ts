import type { Action, Dashboard } from "./generated";

export type { Conversation, Dashboard as Snapshot, NodeRef } from "./generated";
export type Section = Exclude<Dashboard["rows"][number]["section"], "Member">;
export type Target = {
	kind: "conversation" | "node";
	id: string;
	name: string;
};
export type Click = {
	id: string;
	turn: string;
	history: string;
	action: Action;
};
export type DashboardProps = {
	snapshot: Dashboard | null;
	connected: boolean;
	now: number;
	open: (target: Target) => void;
	act: (click: Click) => Promise<"applied" | "stale" | "failed" | "unknown">;
};
