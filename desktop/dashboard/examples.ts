import type { NodeRef, Conversation as Row, Snapshot } from "./contract";

import { projected, projectedNow } from "./generated";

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

type Status = Partial<Pick<Row, "questions">> &
	Pick<Row, "section" | "activity" | "reason" | "action" | "line">;
const working: Status = {
	activity: "Working",
	section: "Working",
	reason: "Working",
	action: null,
};
const finished: Status = {
	activity: "Finished",
	section: "Your turn",
	reason: "Finished",
	action: "Done",
};
const permission: Status = {
	activity: "Waiting",
	section: "Your turn",
	reason: "Asks permission",
	action: null,
};
const done: Status = {
	activity: "Done",
	section: "Done recently",
	reason: "Done",
	action: "Undo",
};
const cut: Status = {
	activity: "Interrupted",
	section: "Interrupted",
	reason: "Cut off",
	action: "Done",
};
const returned: Status = {
	activity: "Finished",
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
		mail: [],
		watches: [],
		questions: 0,
		since: now - min * 60,
		nodes,
		...status,
		agent: "codex",
		history: "1",
		pilot,
		goal,
		watch: "current",
	};
}
function task(
	text: string,
	askedBy?: string,
	status: Status = working,
): Status {
	return { ...status, line: { kind: "task", text, askedBy } };
}
function result(text: string, status: Status = finished): Status {
	return { ...status, line: { kind: "reply", text } };
}
const scene = [
	row(
		"pilot",
		"Rig pilot",
		93,
		[rig, live],
		{
			...working,
			line: { kind: "goal", text: "Finish the live page corrections." },
		},
		undefined,
		"Active",
	),
	row(
		"seq",
		"Live page sequence",
		12,
		[live],
		task("Apply the page sequence corrections.", "Rig pilot"),
		"pilot",
	),
	row(
		"runner",
		"Migration tests",
		4,
		[],
		task("Run the migration tests.", "Live page sequence", permission),
		"seq",
	),
	row(
		"drafts",
		"Live editor and drafts",
		31,
		[live],
		task("Check that drafts survive a reconnect.", "Rig pilot"),
		"pilot",
	),
	row(
		"docs",
		"Guide pilot",
		6,
		[rig],
		task("Prepare the chapters of the user guide.", "You", {
			...permission,
			activity: "Asleep",
			questions: 2,
			reason: "Needs an answer",
		}),
	),
	row(
		"ch1",
		"Chapter on pages",
		22,
		[],
		task("Explain how to create a page.", "Guide pilot"),
		"docs",
	),
	row(
		"ch1a",
		"Screenshots",
		8,
		[],
		task("Capture the editor and the page tree."),
		"ch1",
	),
	row(
		"ch1b",
		"Image shrinker",
		2,
		[],
		task("Compress the guide images."),
		"ch1a",
	),
	row(
		"ch2",
		"Chapter on goals",
		19,
		[],
		task("Describe how a goal continues.", "Guide pilot"),
		"docs",
	),
	row(
		"ch3",
		"Chapter on the journal",
		15,
		[],
		task("Show where to find yesterday’s changes.", "Guide pilot"),
		"docs",
	),
	row(
		"ch4",
		"Plain words",
		6,
		[],
		result("I shortened the introduction.", returned),
		"docs",
	),
	row(
		"ch5",
		"Fact check",
		6,
		[],
		task("Check each example against the app."),
		"docs",
	),
	row(
		"advisor",
		"Advisor",
		7,
		[rig],
		result("May the mockup worker skip the identity check?"),
	),
	row(
		"mockups",
		"Conversation view mockups",
		9,
		[],
		result("The identity check passed.", returned),
		"advisor",
	),
	row(
		"quick",
		"Quick open resize fix",
		25,
		[bugs],
		result(
			"The highlighted result now stays visible as the window shrinks. All 152 tests passed.",
		),
	),
	row(
		"tokens",
		"Token usage panel",
		49,
		[improve],
		result("Local time or UTC?"),
	),
	row(
		"editor",
		"Editor polish",
		3,
		[bugs],
		task("Review the editing experience.", "You"),
	),
	row(
		"bugs",
		"Bug check",
		3,
		[],
		task("Test pasting from an empty clipboard.", "Editor polish"),
		"editor",
	),
	row(
		"ime",
		"IME input spike",
		9,
		[path(work, "Bug fixes", "Japanese input")],
		task("Try Japanese composition events."),
		"editor",
	),
	row(
		"search",
		"Search pilot",
		18,
		[improve],
		task("Make large collections faster to search."),
	),
	row(
		"index",
		"Index builder",
		44,
		[],
		task("Rebuild the index for 40,000 notes.", "Search pilot"),
		"search",
	),
	row("monitor", "Deploy monitor", 67, [rig], cut),
	row(
		"digest",
		"Evening digest",
		4,
		[path("Journal")],
		task("Collect today’s changes."),
	),
	row(
		"journal",
		"Journal keeper",
		13,
		[path("Journal")],
		task("Update the journal."),
	),
	row("simplify", "Simplify check", 2, [live], task("Review the page tree.")),
	row(
		"drift",
		"Goal check",
		13,
		[],
		{ ...cut, reason: "Stopped by you" },
		undefined,
		"Paused",
	),
	row(
		"storage",
		"Storage format notes",
		140,
		[rig],
		task("Compare the two storage formats."),
	),
	row(
		"trip",
		"Trip planning",
		162,
		[path(personal)],
		result("The train leaves at 09:12.", done),
	),
	row(
		"resize",
		"Sidebar resize",
		210,
		[bugs],
		result("The sidebar now remembers its width.", done),
	),
	row(
		"appliances",
		"Appliance pilot",
		14,
		[appliances],
		task("Compare kitchen appliances.", "You"),
	),
	row(
		"oven",
		"Oven comparison",
		14,
		[path(kitchen, "Layout", "Appliances", "Oven")],
		task("Find ovens that fit the new layout."),
		"appliances",
	),
	row(
		"dates",
		"Delivery dates",
		14,
		[],
		task("Confirm delivery with both shops.", undefined, permission),
		"oven",
	),
	row(
		"fridge",
		"Fridge search",
		9,
		[],
		task("Check which models open to the left."),
		"appliances",
	),
	row(
		"lights",
		"Light plan",
		6,
		[path(kitchen, "Layout", "Lighting")],
		task("Place the lamps above the counter."),
	),
	row(
		"quotes",
		"Quote comparison",
		31,
		[path(kitchen, "Budget"), savings],
		result(
			"Which builder should I contact, the cheapest or the one who can start in March?",
		),
	),
	row(
		"payments",
		"Payment pilot",
		22,
		[appliances, path(personal, "Savings", "Big purchases")],
		task("Spread the payments over three months."),
	),
	row(
		"warranty",
		"Warranty check",
		18,
		[],
		task("Read the shop’s warranty.", "Payment pilot", permission),
		"payments",
	),
	row(
		"price",
		"Price watch",
		5,
		[],
		task("Compare today’s prices with last week."),
		"payments",
	),
	row(
		"away",
		"Planning pilot",
		8,
		[path(kitchen), path(personal, "Calendar", "Holidays")],
		task("Plan the building work around our holiday."),
	),
	row(
		"builder",
		"Builder dates",
		8,
		[],
		task("Ask the builder which weeks are free.", undefined, permission),
		"away",
	),
	row(
		"tax",
		"Tax return",
		12,
		[savings],
		result("The home office deduction is included."),
		undefined,
		"Complete",
	),
];

function examples(mode: string | null): Row[] {
	switch (mode) {
		case "rules":
			return projected.map((r) => ({
				...r,
				since: r.since === null ? null : now - (projectedNow - r.since),
			}));
		case "empty":
			return [];
		case "pilot":
			return scene.filter((r) => r.id === "pilot");
		case "one":
			return scene.filter((r) => r.id === "quick");
		case "delegated":
			return [
				row("lead", "Lead", 1, [rig], task("Review changes.")),
				row(
					"child",
					"Worker",
					1,
					[],
					result("All tests passed.", returned),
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
					task(
						"Check the editor at different window sizes.",
						undefined,
						i % 10 === 5 ? permission : working,
					),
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

const terminal = [
	{ id: "93", name: "Kitchen layout" },
	{ id: "94", name: "Walking routes" },
];

export function example(mode: string | null): Snapshot {
	const rows = examples(mode);
	const total = rows.filter((r) => r.agent === "codex").length;
	const base = { rows, total, checked: total, failed: [], terminal: [] };
	switch (mode) {
		case "partial-resume":
		case "restart":
			return {
				...base,
				total: 5,
				checked: 5,
				rows: [
					row("1", "Deployment", 30, [rig], cut),
					row("2", "Review", 29, [rig], cut, "1"),
					row("3", "Shelves", 27, [path(kitchen)], cut),
					row("4", "Paused", 22, [rig], { ...cut, reason: "Stopped by you" }),
					{
						...row("5", "Offline", 20, [rig], cut),
						watch: "catching up" as const,
					},
				],
			};
		case "settled":
			return { ...base, rows: [], total: 92, checked: 92 };
		case "checking":
		case "see": {
			const checking = mode === "checking";
			return {
				total: 92,
				checked: checking ? 34 : 92,
				terminal,
				failed: checking ? [{ id: "75", name: "Tile samples" }] : [],
				rows: [
					row(
						"4",
						"Tide tables",
						9,
						[path("Coastal walks")],
						result("I found two morning crossings. Which one works best?"),
					),
					{
						...row(
							"12",
							"Route notes",
							8,
							[path("Coastal walks")],
							task("Check the trail markers."),
						),
						watch: checking ? "catching up" : "current",
					},
					row("15", "Lighting plan", 6, [path(kitchen)], permission),
					row("17", "Shelf measurements", 13, [path(kitchen)], cut),
					row(
						"42",
						"Print layout",
						25,
						[path("Coastal walks")],
						result("The proofs are ready.", done),
					),
				],
			};
		}
		case "failed":
			return {
				...base,
				rows: [],
				total: 92,
				checked: 91,
				failed: [{ id: "75", name: "Tile samples" }],
			};
		case "terminal":
			return { ...base, rows: [], total: 0, checked: 0, terminal };
		case "stale":
			return {
				...base,
				rows: [row("17", "Shelf measurements", 13, [path(kitchen)], cut)],
				total: 1,
				checked: 1,
			};
		case "offline":
			return {
				...base,
				checked: 0,
				failed: rows.map(({ id, name }) => ({ id, name })),
			};
		default:
			return base;
	}
}

export function completed(r: Row): Row {
	if (r.mail.length)
		return { ...r, reason: r.mail[0], mail: r.mail.slice(1), action: "Undo" };
	return { ...r, ...done, since: now };
}
export function restored(r: Row): Row {
	return {
		...r,
		...finished,
		mail: r.reason === "Done" ? r.mail : [r.reason, ...r.mail],
	};
}
