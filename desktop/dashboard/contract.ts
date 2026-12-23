// The pilot supplies this projection, including eligibility and placement.
// Strings preserve 64-bit Rig IDs. All times are Unix seconds.
export type NodeRef = { id: string; name: string };
export type Section = "Your turn" | "Interrupted" | "Working" | "Done recently";
export type Conversation = {
	id: string;
	name: string;
	turn: string;
	pilot?: string;
	nodes: NodeRef[][];
	agent: "codex" | "claude";
	line?:
		| { kind: "reply" | "goal"; text: string }
		| { kind: "task"; text: string; askedBy?: string };
	section: Section | "Member";
	reason:
		| "Working"
		| "Waiting for next goal turn"
		| "Asks permission"
		| "Needs an answer"
		| "Finished"
		| "Failed"
		| "Goal stalled"
		| "Stopped by you"
		| "Cut off"
		| "Usage limited"
		| "Done";
	goal?:
		| "Active"
		| "Complete"
		| "Blocked"
		| "Paused"
		| "Budget limited"
		| "Usage limited";
	since: number | null;
	watch: "current" | "catching up" | number;
	action: "Done" | "Undo" | null;
};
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
