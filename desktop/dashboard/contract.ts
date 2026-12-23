import type { Conversation } from "./generated";

export type { Conversation, NodeRef } from "./generated";
export type Section = Exclude<Conversation["section"], "Member">;
export type Target = {
	kind: "conversation" | "node";
	id: string;
	name: string;
};
export type DashboardProps = {
	rows: Conversation[];
	now: number;
	open: (target: Target) => void;
	act: (
		id: string,
		turn: string,
		action: NonNullable<Conversation["action"]>,
	) => void;
};
