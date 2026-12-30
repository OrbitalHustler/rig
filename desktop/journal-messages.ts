export type Position = { turn: string; item?: string };
export type JournalMessage = {
	turn: string;
	item: string;
	text: string;
	user: boolean;
	at: number | null;
};

export function messageGroups(
	messages: JournalMessage[],
	replies: boolean,
	searching: boolean,
) {
	const groups: JournalMessage[][] = [];
	for (const message of messages) {
		if (!message.user && !replies) continue;
		const last = groups.at(-1);
		if (!searching && !message.user && last && !last[0].user)
			last.push(message);
		else groups.push([message]);
	}
	return groups;
}
