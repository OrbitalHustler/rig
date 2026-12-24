export type Draft = { choice?: string; words: string; skip?: boolean };
// Card entries have a conversation-wide ID, stable even if a turn changes.
export type Moment = string;
export type Question = {
	id: string;
	text: string;
	why?: string;
	choices: { label: string; description?: string }[];
	ownWords: boolean;
	draft: Draft;
	moment: Moment;
};
export type Group = {
	key: string;
	native?: { blocking: boolean };
	questions: Question[];
	sending?: boolean;
};
export type Mail = {
	id: string;
	from: string;
	atMs: number;
	text: string;
	moment: Moment;
	read: boolean;
	later?: string;
	closed?: string;
	editable?: boolean;
	editing?: boolean;
	draft?: string;
};
export type Action =
	| { kind: "draft"; group: string; id: string; draft: Draft }
	| { kind: "send"; group: string; answers: { id: string; text: string }[] }
	| { kind: "edit" | "cancel" | "remove" | "now"; id: string }
	| { kind: "change" | "replace"; id: string; text: string };
export type Cards = {
	groups: Group[];
	inbox: Mail[];
	retained: string[];
	warning?: string;
	act: (conversation: string, action: Action) => void;
};
export function words(d: Draft) {
	return [d.choice, d.words.trim()].filter(Boolean).join("\n");
}
