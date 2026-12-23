import type { NodeRef, Conversation as Row } from "./contract";

// Fixed local winter date so the example always includes 02:10.
const at = new Date(2026, 11, 23, 13, 47);
export const now = at.getTime() / 1000;
const work = "Rig development",
	kitchen = "New kitchen",
	personal = "Personal";
const path = (...names: string[]): NodeRef[] =>
	names.map((name, i) => ({ name, id: names.slice(0, i + 1).join("/") }));
const rig = path(work),
	bugs = path(work, "Bug fixes"),
	improve = path(work, "Improvements"),
	live = path(work, "Live pages"),
	appliances = path(kitchen, "Layout", "Appliances"),
	savings = path(personal, "Savings");

type Status = Pick<Row, "section" | "reason" | "action" | "lastWords">;
const CLAUDE = new Set([
	"advisor",
	"mockups",
	"docs",
	"ch1",
	"ch1a",
	"ch1b",
	"quotes",
	"tax",
	"payments",
	"warranty",
	"digest",
	"journal",
	"simplify",
	"away",
]);
const working: Status = { section: "Working", reason: "Working", action: null };
const finished: Status = {
	section: "Your turn",
	reason: "Finished",
	action: "Done",
};
const permission: Status = {
	section: "Your turn",
	reason: "Asks permission",
	action: null,
};
const done: Status = {
	section: "Done recently",
	reason: "Done",
	action: "Undo",
};
const cut: Status = {
	section: "Interrupted",
	reason: "Cut off",
	action: "Done",
};
const returned: Status = {
	section: "Member",
	reason: "Finished",
	action: null,
};
function row(
	id: string,
	name: string,
	min: number,
	nodes: NodeRef[][],
	status: Status,
	pilot?: string,
	goal?: Row["goal"],
): Row {
	return {
		id,
		name,
		turn: `turn-${id}`,
		since: now - min * 60,
		nodes,
		...status,
		agent: CLAUDE.has(id) ? "claude" : "codex",
		pilot,
		goal,
		watch: "current",
	};
}
const scene = [
	row("pilot", "Rig pilot", 93, [rig, live], working, undefined, "Active"),
	row("seq", "Live page sequence", 12, [live], working, "pilot"),
	row("runner", "Migration tests", 4, [], permission, "seq"),
	row("drafts", "Live editor and drafts", 31, [live], working, "pilot"),
	row("docs", "Guide pilot", 6, [rig], {
		...permission,
		reason: "Needs an answer",
	}),
	row("ch1", "Chapter on pages", 22, [], working, "docs"),
	row("ch1a", "Screenshots", 8, [], working, "ch1"),
	row("ch1b", "Image shrinker", 2, [], working, "ch1a"),
	row("ch2", "Chapter on goals", 19, [], working, "docs"),
	row("ch3", "Chapter on the journal", 15, [], working, "docs"),
	row(
		"ch4",
		"Plain words",
		6,
		[],
		{ ...returned, lastWords: "I shortened the introduction." },
		"docs",
	),
	row("ch5", "Fact check", 6, [], working, "docs"),
	row("advisor", "Advisor", 7, [rig], {
		...permission,
		reason: "Needs an answer",
	}),
	row(
		"mockups",
		"Conversation view mockups",
		9,
		[],
		{ ...returned, lastWords: "The identity check passed." },
		"advisor",
	),
	row("quick", "Quick open resize fix", 25, [bugs], {
		...finished,
		lastWords:
			"The highlighted result now stays visible as the window shrinks. All 152 tests passed.",
	}),
	row("tokens", "Token usage panel", 49, [improve], {
		...permission,
		reason: "Needs an answer",
	}),
	row("editor", "Editor polish", 3, [bugs], working),
	row("bugs", "Bug check", 3, [], working, "editor"),
	row(
		"ime",
		"IME input spike",
		9,
		[path(work, "Bug fixes", "Japanese input")],
		working,
		"editor",
	),
	row("search", "Search pilot", 18, [improve], working),
	row("index", "Index builder", 44, [], working, "search"),
	row("monitor", "Deploy monitor", 67, [rig], cut),
	row("digest", "Evening digest", 4, [path("Journal")], working),
	row("journal", "Journal keeper", 13, [path("Journal")], working),
	row("simplify", "Simplify check", 2, [live], working),
	row(
		"drift",
		"Goal check",
		13,
		[],
		{ ...cut, reason: "Stopped by you" },
		undefined,
		"Paused",
	),
	row("storage", "Storage format notes", 140, [rig], working),
	row("trip", "Trip planning", 162, [path(personal)], {
		...done,
		lastWords: "The train leaves at 09:12.",
	}),
	row("resize", "Sidebar resize", 210, [bugs], {
		...done,
		lastWords: "The sidebar now remembers its width.",
	}),
	row("appliances", "Appliance pilot", 14, [appliances], working),
	row(
		"oven",
		"Oven comparison",
		14,
		[path(kitchen, "Layout", "Appliances", "Oven")],
		working,
		"appliances",
	),
	row("dates", "Delivery dates", 14, [], permission, "oven"),
	row("fridge", "Fridge search", 9, [], working, "appliances"),
	row(
		"lights",
		"Light plan",
		6,
		[path(kitchen, "Layout", "Lighting")],
		working,
	),
	row("quotes", "Quote comparison", 31, [path(kitchen, "Budget"), savings], {
		...permission,
		reason: "Needs an answer",
	}),
	row(
		"payments",
		"Payment pilot",
		22,
		[appliances, path(personal, "Savings", "Big purchases")],
		working,
	),
	row("warranty", "Warranty check", 18, [], permission, "payments"),
	row("price", "Price watch", 5, [], working, "payments"),
	row(
		"away",
		"Planning pilot",
		8,
		[path(kitchen), path(personal, "Calendar", "Holidays")],
		working,
	),
	row("builder", "Builder dates", 8, [], permission, "away"),
	row(
		"tax",
		"Tax return",
		12,
		[savings],
		{ ...finished, lastWords: "The home office deduction is included." },
		undefined,
		"Complete",
	),
];

export function examples(mode: string | null): Row[] {
	switch (mode) {
		case "empty":
			return [];
		case "one":
			return scene.filter((r) => r.id === "quick");
		case "delegated":
			return [
				row("lead", "Lead", 1, [rig], working),
				row(
					"child",
					"Worker",
					1,
					[],
					{ ...returned, lastWords: "All tests passed." },
					"lead",
				),
			];
		case "many":
			return Array.from({ length: 200 }, (_, i) =>
				row(
					String(i),
					`Conversation ${i + 1}`,
					200 - i,
					[i < 100 ? rig : savings],
					i % 10 === 5 ? permission : working,
					i % 10 === 0 ? undefined : String(i % 10 <= 5 ? i - 1 : i - (i % 10)),
				),
			);
		case "long":
			return scene.map((r) => ({
				...r,
				name:
					r.name +
					" in a long conversation about ".repeat(4) +
					"window resizing",
				nodes: r.nodes.map((p) =>
					p.map((n) => ({
						...n,
						name: n.name + " and a very long project name".repeat(3),
					})),
				),
			}));
		case "offline": {
			const since = new Date(at);
			since.setHours(2, 10);
			return scene.map((r) => ({
				...r,
				watch: since.getTime() / 1000,
				action: null,
			}));
		}
		default:
			return scene;
	}
}
export function completed(r: Row): Row {
	return { ...r, ...done, since: now };
}
export function restored(r: Row): Row {
	return { ...r, ...finished };
}
