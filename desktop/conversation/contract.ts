import type { Conversation, Navigate, NodeRef } from "../dashboard/contract";

type Link =
	| ({ kind: "conversation" } & Conversation)
	| ({ kind: "node" } & NodeRef);

import type * as Saved from "./generated";
export type Part = Saved.Part & { source?: string };
export type Message = Extract<Saved.Body, { kind: "message" }> & {
	presentationKey?: string;
	transfer?: import("./transfers").TransferLink;
	transfers?: Record<string, import("./transfers").TransferLink>;
	writing?: boolean;
	source?: string;
	cards?: import("../writing/generated").Cards;
	provisional?: boolean;
};
export type Step = Extract<Saved.Body, { kind: "step" }>;
export type Item =
	| import("../writing/contract").Attempt
	| (Pick<Saved.SavedItem, "id" | "atMs"> &
			(
				| Message
				| Step
				| { kind: "asked"; questions: { moment: string; text: string }[] }
				| { kind: "notice"; text: string; error?: boolean }
			));
export type Turn = Pick<Saved.Turn, "id"> & { items: Item[] };

export type ReaderProps = {
	cards?: import("../questions/contract").Cards;
	writing?: import("../writing/contract").Writing;
	conversation: Conversation;
	now: number;
	turns: Turn[];
	earlier?: () => void;
	open: Navigate;
	links: Partial<Record<string, Link>>;
	detail: (turn: string, item: string) => Promise<Part[]>;
};

export function peopleLinks(rows: Conversation[]): ReaderProps["links"] {
	return Object.fromEntries(
		rows.map((r) => [`rig:chat/${r.id}`, { kind: "conversation", ...r }]),
	);
}
export function peer(links: ReaderProps["links"], id: string) {
	const row = links[`rig:chat/${id}`];
	return row?.kind === "conversation" ? row : undefined;
}
