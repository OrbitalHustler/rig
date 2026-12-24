import type { Item, Turn } from "../conversation/contract";
import { now } from "../conversation/examples";
import type { Action, Cards, Draft, Mail, Question } from "./contract";
import { words } from "./contract";

const reasons = [
	"It sets the length and difficulty readers see first.",
	"The print edition will stay on sale for two seasons. Tide times change every day.",
	"The last sailing leaves before sunset in October.",
	"The old guide and the sign use different names.",
	"The map key has space for one more symbol.",
	"The timetable changes in September.",
	"The larger scale needs another fold.",
	"A separate sheet could use larger type.",
	"Two footbridges close from November to March.",
	"Three lines fit beneath the photograph.",
];
const prompts = [
	[
		"Which walk should open the guide?",
		"North cliffs",
		"Dune path",
		"East loop",
		"Harbour",
		"Woodland",
		"All six",
	],
	[
		"Should we include a full tide table or link to the harbour office for live updates?",
		"Full table",
		"Link only",
	],
	["Keep the ferry crossing?", "Yes", "No"],
	["What should we call the west trailhead?", "West Pier", "Old quay"],
	["How should we mark steep paths?", "Symbol", "Words"],
	["Include bus times?", "Yes", "No"],
	["Which map scale works best?", "1:25,000", "1:50,000"],
	["Print the accessible route separately?", "Yes", "No"],
	["Add the winter diversions?", "Yes", "No"],
	["What should the back cover say?"],
];
export type Demo = Omit<Cards, "act"> & { scene: string };
type Saved = {
	retained: string[];
	request?: string;
	answers: Record<string, Draft>;
	edits: Mail[];
};
function storage(scene: string) {
	return `rig-preview/coastal/v2/${scene}`;
}
export function save(cards: Demo) {
	const record: Saved = {
		retained: cards.retained,
		request: cards.groups.find((g) => g.native)?.key,
		answers: {},
		edits: cards.inbox.filter(
			(m) => m.draft !== undefined && !m.closed && !m.read,
		),
	};
	for (const group of cards.groups)
		for (const q of group.questions)
			record.answers[JSON.stringify([group.key, q.id])] = q.draft;
	localStorage.setItem(storage(cards.scene), JSON.stringify(record));
}
export function example(scene: string, turn: Turn): Demo | undefined {
	if (!["questions", "native", "withdrawn"].includes(scene)) return;
	let saved: Saved | undefined;
	let warning: string | undefined;
	try {
		saved = JSON.parse(localStorage.getItem(storage(scene)) ?? "null");
	} catch {
		warning = "Could not restore the example drafts.";
	}
	function moment(id: string, text: string, atMs: number) {
		turn.items.push({ kind: "notice", text, atMs, id });
		return id;
	}
	const inbox: Mail[] = [
		{
			id: "301",
			text: "Keep the names from the old map in the index.",
			from: "You",
			read: false,
			editable: true,
		},
		{
			id: "302",
			text: "The map key still needs a scale.",
			from: "Map checks",
			read: true,
			later: "After the print proof",
		},
		{
			id: "303",
			text: "Check the margins on the foldout.",
			from: "Print layout",
			read: true,
			closed: "Added a 4 mm margin.",
		},
	].map((m, i) => {
		const atMs = (now - 240 + i * 30) * 1000;
		return {
			...m,
			atMs,
			moment: moment(m.id, `${m.from} · ${m.text}`, atMs),
			draft: saved?.edits.find((c) => c.id === m.id)?.draft,
		};
	});
	const native = scene === "native";
	const key = native ? (saved?.request ?? "request-1") : "rig";
	const questions: Question[] = prompts
		.slice(0, native ? 2 : 10)
		.map(([text, ...choices], i) => {
			const id = `q${i}`;
			return {
				id,
				text,
				why: native ? "Route options" : reasons[i],
				choices: choices.map((label) => ({
					label,
					description: native
						? `Use ${label.toLowerCase()} in the proof.`
						: undefined,
				})),
				ownWords: true,
				draft: saved?.answers[JSON.stringify([key, id])] ?? { words: "" },
				moment: id,
			};
		});
	function asked(batch: Question[], atMs: number) {
		if (batch.length === 1) {
			moment(batch[0].moment, batch[0].text, atMs);
			return;
		}
		turn.items.push({
			kind: "asked",
			id: `asked-${batch[0].moment}`,
			atMs,
			questions: batch.map(({ moment, text }) => ({ moment, text })),
		});
	}
	if (scene === "withdrawn") {
		asked(questions.slice(0, 1), (now - 145) * 1000);
		asked(questions.slice(1), (now - 132) * 1000);
	} else asked(questions, (now - 145) * 1000);
	turn.items.push({
		kind: "message",
		from: "agent",
		id: "proof",
		atMs: (now - 8) * 1000,
		parts: [
			{
				kind: "text",
				text: native
					? "I need both route choices before I can prepare the proof."
					: "I’ve checked all six walks. While you decide, I’ll finish the map key and compare the distances against the field notes.",
			},
		],
	});
	for (const mail of saved?.edits ?? []) {
		if (!inbox.some((m) => m.id === mail.id)) {
			inbox.unshift({
				...mail,
				editing: false,
				moment: moment(mail.id, mail.text, mail.atMs),
			});
		}
	}
	return {
		scene,
		inbox,
		warning,
		retained: saved?.retained ?? [],
		groups: [
			{
				key,
				native: native ? { blocking: true } : undefined,
				questions,
			},
		],
	};
}

type Result = { cards: Demo; entry?: Item };
export function applyCard(
	cards: Demo,
	action: Action | { kind: "note"; text: string },
	held: boolean,
): Result {
	const { groups, inbox } = cards;
	if (action.kind === "draft") {
		return {
			cards: {
				...cards,
				groups: groups.map((g) =>
					g.key !== action.group
						? g
						: {
								...g,
								questions: g.questions.map((q) =>
									q.id === action.id ? { ...q, draft: action.draft } : q,
								),
							},
				),
			},
		};
	}
	const item = crypto.randomUUID();
	const atMs = now * 1000;
	const moment = item;
	if (action.kind === "note") {
		const card = {
			id: item,
			from: "You",
			text: action.text,
			moment,
			atMs,
			read: false,
			editable: true,
		};
		return {
			cards: { ...cards, inbox: [card, ...inbox] },
			entry: {
				kind: "notice",
				text: `For later · ${action.text}`,
				atMs,
				id: item,
			},
		};
	}
	if (action.kind === "send") {
		const group = groups.find((g) => g.key === action.group);
		if (!group) return { cards };
		const chosen = group.questions.filter((q) =>
			action.answers.some((a) => a.id === q.id && a.text === words(q.draft)),
		);
		if (group.native && chosen.length !== group.questions.length)
			return { cards };
		const left = group.questions.filter((q) => !chosen.includes(q));
		const withdrawn =
			cards.scene === "withdrawn" && !cards.retained.length
				? chosen.shift()
				: undefined;
		const batch: Mail[] = chosen.map((q) => ({
			id: crypto.randomUUID(),
			from: "You",
			moment,
			atMs,
			text: `${q.text} ${words(q.draft)}`,
			read: !held,
		}));
		const next = groups.filter((g) => g !== group);
		if (left.length) next.push({ ...group, questions: left });
		const retained = withdrawn
			? [
					`Taken back · answer not sent\n${withdrawn.text} ${words(withdrawn.draft)}`,
				]
			: cards.retained;
		return {
			cards: {
				...cards,
				retained,
				warning: undefined,
				groups: next,
				inbox: group.native ? inbox : [...batch, ...inbox],
			},
			entry: batch.length
				? held
					? {
							kind: "notice",
							id: item,
							atMs,
							text: `Waiting for you · ${batch.map((b) => b.text).join("\n")}`,
						}
					: {
							kind: "message",
							from: "user",
							atMs,
							id: item,
							parts: [
								{ kind: "text", text: batch.map((b) => b.text).join("\n\n") },
							],
						}
				: undefined,
		};
	}
	const target = inbox.find((m) => m.id === action.id);
	if (!target?.editable || target.read || target.closed) return { cards };
	if (action.kind === "now" && held)
		return { cards: { ...cards, warning: "Resume before sending this note." } };
	if (
		target.editing !== true &&
		["replace", "change", "cancel"].includes(action.kind)
	)
		return { cards };
	const next = { ...target };
	let entry: Item | undefined;
	switch (action.kind) {
		case "edit":
			next.editing = true;
			next.draft ??= target.text;
			break;
		case "change":
			next.draft = action.text;
			break;
		case "cancel":
			next.editing = false;
			break;
		case "replace":
			next.text = action.text;
			next.draft = undefined;
			next.editing = false;
			next.moment = moment;
			entry = {
				kind: "notice",
				id: item,
				atMs,
				text: `Updated · ${action.text}`,
			};
			break;
		case "remove":
			next.closed = "Removed";
			break;
		case "now":
			next.read = true;
			next.moment = moment;
			entry = {
				kind: "message",
				from: "user",
				id: item,
				atMs,
				parts: [{ kind: "text", text: next.text }],
			};
	}
	return {
		cards: {
			...cards,
			inbox: inbox.map((m) =>
				m === target
					? next
					: action.kind === "edit"
						? { ...m, editing: false }
						: m,
			),
		},
		entry,
	};
}

// A terminal command hands over the open inbox. Resuming releases held answers.
export function handOver(cards: Demo, all: boolean): Demo {
	return {
		...cards,
		inbox: cards.inbox.map((m) =>
			m.closed || m.editing || m.read || (!all && m.editable)
				? m
				: { ...m, read: true },
		),
	};
}
export function retire(cards: Demo, replace: boolean): Demo {
	const groups = cards.groups.filter((g) => !g.native);
	const old = cards.groups.find((g) => g.native);
	if (!old) return cards;
	const copy = old.questions.map((q) => words(q.draft)).filter(Boolean);
	if (replace)
		groups.push({
			...old,
			key: crypto.randomUUID(),
			questions: old.questions.map((q) => ({ ...q, draft: { words: "" } })),
		});
	return {
		...cards,
		groups,
		retained: copy.length
			? [...cards.retained, `Request ended · not sent\n${copy.join("\n")}`]
			: cards.retained,
	};
}
