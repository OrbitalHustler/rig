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

type Status = Pick<Row, "section" | "reason" | "action">;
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
	preview: string,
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
		preview,
		pilot,
		goal,
		watch: "current",
	};
}
const scene = [
	row(
		"pilot",
		"Rig pilot",
		93,
		[rig, live],
		working,
		"Review the page sequence corrections.",
		undefined,
		"Active",
	),
	row(
		"seq",
		"Live page sequence",
		12,
		[live],
		working,
		"Apply the approved design corrections.",
		"pilot",
	),
	row(
		"runner",
		"Migration tests",
		4,
		[],
		permission,
		"Run the network migration tests.",
		"seq",
	),
	row(
		"drafts",
		"Live editor and drafts",
		31,
		[live],
		working,
		"Check that unsaved text survives a reconnect.",
		"pilot",
	),
	row(
		"docs",
		"Guide pilot",
		6,
		[rig],
		{ ...permission, reason: "Needs an answer" },
		"Prepare the chapters of the user guide.",
	),
	row(
		"ch1",
		"Chapter on pages",
		22,
		[],
		working,
		"Explain how to create a page.",
		"docs",
	),
	row(
		"ch1a",
		"Screenshots",
		8,
		[],
		working,
		"Take screenshots of the editor.",
		"ch1",
	),
	row(
		"ch1b",
		"Image shrinker",
		2,
		[],
		working,
		"Compress the guide images.",
		"ch1a",
	),
	row(
		"ch2",
		"Chapter on goals",
		19,
		[],
		working,
		"Describe how goals continue.",
		"docs",
	),
	row(
		"ch3",
		"Chapter on the journal",
		15,
		[],
		working,
		"Explain the journal.",
		"docs",
	),
	row("ch4", "Plain words", 6, [], returned, "Review the language.", "docs"),
	row("ch5", "Fact check", 6, [], working, "Check all examples.", "docs"),
	row(
		"advisor",
		"Advisor",
		7,
		[rig],
		{ ...permission, reason: "Needs an answer" },
		"Review the identity check in the mockup worker.",
	),
	row(
		"mockups",
		"Conversation view mockups",
		9,
		[],
		returned,
		"Check the identity boundary.",
		"advisor",
	),
	row(
		"quick",
		"Quick open resize fix",
		25,
		[bugs],
		finished,
		"Keep the highlighted result visible when the window shrinks.",
	),
	row(
		"tokens",
		"Token usage panel",
		49,
		[improve],
		{ ...permission, reason: "Needs an answer" },
		"Decide how to split token usage by local day or UTC.",
	),
	row(
		"editor",
		"Editor polish",
		3,
		[bugs],
		working,
		"Review the editing experience.",
	),
	row(
		"bugs",
		"Bug check",
		3,
		[],
		working,
		"Test pasting with an empty clipboard.",
		"editor",
	),
	row(
		"ime",
		"IME input spike",
		9,
		[path(work, "Bug fixes", "Japanese input")],
		working,
		"Try composition events in the input handler.",
		"editor",
	),
	row(
		"search",
		"Search pilot",
		18,
		[improve],
		working,
		"Improve search over large collections.",
	),
	row(
		"index",
		"Index builder",
		44,
		[],
		working,
		"Rebuild the index over 40,000 notes.",
		"search",
	),
	row("monitor", "Deploy monitor", 67, [rig], cut, "Check the deployment."),
	row(
		"digest",
		"Evening digest",
		4,
		[path("Journal")],
		working,
		"Collect today’s changes.",
	),
	row(
		"journal",
		"Journal keeper",
		13,
		[path("Journal")],
		working,
		"Update the journal.",
	),
	row(
		"simplify",
		"Simplify check",
		2,
		[live],
		working,
		"Review the page tree.",
	),
	row(
		"drift",
		"Goal check",
		13,
		[],
		{ ...cut, reason: "Stopped by you" },
		"Check whether the goal still fits.",
		undefined,
		"Paused",
	),
	row(
		"storage",
		"Storage format notes",
		140,
		[rig],
		working,
		"Compare two storage formats.",
	),
	row(
		"trip",
		"Trip planning",
		162,
		[path(personal)],
		done,
		"Book a train for the trip.",
	),
	row("resize", "Sidebar resize", 210, [bugs], done, "Resize the sidebar."),
	row(
		"appliances",
		"Appliance pilot",
		14,
		[appliances],
		working,
		"Compare kitchen appliances.",
	),
	row(
		"oven",
		"Oven comparison",
		14,
		[path(kitchen, "Layout", "Appliances", "Oven")],
		working,
		"Compare the ovens.",
		"appliances",
	),
	row(
		"dates",
		"Delivery dates",
		14,
		[],
		permission,
		"Ask two shops for their delivery dates.",
		"oven",
	),
	row(
		"fridge",
		"Fridge search",
		9,
		[],
		working,
		"Check which fridges open to the left.",
		"appliances",
	),
	row(
		"lights",
		"Light plan",
		6,
		[path(kitchen, "Layout", "Lighting")],
		working,
		"Place the lamps above the counter.",
	),
	row(
		"quotes",
		"Quote comparison",
		31,
		[path(kitchen, "Budget"), savings],
		{ ...permission, reason: "Needs an answer" },
		"Compare three quotes for the kitchen renovation.",
	),
	row(
		"payments",
		"Payment pilot",
		22,
		[appliances, path(personal, "Savings", "Big purchases")],
		working,
		"Spread the payments over three months.",
	),
	row(
		"warranty",
		"Warranty check",
		18,
		[],
		permission,
		"Read the warranty on the shop’s website.",
		"payments",
	),
	row(
		"price",
		"Price watch",
		5,
		[],
		working,
		"Compare today’s prices with last week.",
		"payments",
	),
	row(
		"away",
		"Planning pilot",
		8,
		[path(kitchen), path(personal, "Calendar", "Holidays")],
		working,
		"Plan the building work.",
	),
	row(
		"builder",
		"Builder dates",
		8,
		[],
		permission,
		"Ask the builder which weeks are free.",
		"away",
	),
	row(
		"tax",
		"Tax return",
		12,
		[savings],
		finished,
		"Check the home office deduction.",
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
				row("lead", "Lead", 1, [rig], working, "Review changes."),
				row("child", "Worker", 1, [], returned, "Run tests.", "lead"),
			];
		case "many":
			return Array.from({ length: 200 }, (_, i) =>
				row(
					String(i),
					`Conversation ${i + 1}`,
					200 - i,
					[i < 100 ? rig : savings],
					i % 10 === 5 ? permission : working,
					"Check the editor across different window sizes.",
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
