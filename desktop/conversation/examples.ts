import type { Conversation } from "../dashboard/contract";
import type { Item, Message, ReaderProps, Step, Turn } from "./contract";
import { peopleLinks } from "./contract";

export const now = new Date(2026, 11, 23, 15, 30).getTime() / 1000;
function person(
	id: string,
	name: string,
	agent: Conversation["agent"] = "codex",
): Conversation {
	return {
		id,
		name,
		agent,
		section: "Working",
		activity: "Working",
		questions: 0,
		watches: [],
		reason: "Working",
		since: now - 4140,
		action: null,
		nodes: [],
		turn: "t",
		mail: [],
		watch: "current",
	};
}
export const guide = person("guide", "Coastal field guide");
const maps = person("maps", "Map checks", "claude");
const print = person("print", "Print layout", "claude");
export const links: ReaderProps["links"] = {
	...peopleLinks([guide, maps, print]),
	"rig:node/maps": { kind: "conversation", ...maps },
	"rig:node/print": { kind: "conversation", ...print },
};
function message(
	id: string,
	from: Message["from"],
	minutes: number,
	text: string,
	to?: Conversation,
): Item {
	return {
		kind: "message",
		id,
		atMs: (now - minutes * 60) * 1000,
		from: typeof from === "string" ? from : { id: from.id },
		to: to && { id: to.id },
		parts: [{ kind: "text", text }],
	};
}
const commands = [
	"npm run check",
	"git diff --stat",
	"python3 check_links.py",
	"node scripts/render.mjs",
	"npm test -- routes",
	"git status --short",
	"python3 count_pages.py",
];
function steps(n: number, commandsOnly = false): Item[] {
	return Array.from({ length: n }, (_, i) => {
		const k = i % 13;
		const action: Step["action"] = commandsOnly
			? "command"
			: k < 2
				? "read"
				: k === 3
					? "change"
					: k === 8
						? "search"
						: "command";
		const label =
			action === "command"
				? commands[i % commands.length]
				: action === "search"
					? "coastal paths"
					: `routes/stage-${i + 1}.md`;
		const failed = action === "command" && i % 29 === 6;
		return {
			kind: "step",
			id: `s${i}`,
			atMs: null,
			label,
			action,
			state: failed ? "failed" : "completed",
			durationMs: (i * 1519) % 21000,
			exitCode: action === "command" ? Number(failed) : undefined,
		};
	});
}
export async function detail(turn: string, id: string) {
	const i = Number(id.replace(/^\D+/, ""));
	if (turn !== "commands" && id !== "running" && id !== "missing") {
		switch (i % 13) {
			case 0:
			case 1:
				return [
					{
						kind: "text" as const,
						text: `Stage ${i + 1}\nThe path follows the coast to the ferry landing.`,
					},
				];
			case 3:
				return [
					{
						kind: "text" as const,
						text: "@@ -1 +1 @@\n- Landing\n+ East Pier",
					},
				];
			case 8:
				return [
					{ kind: "text" as const, text: "2 results in the route index" },
				];
		}
	}
	if (id === "missing") throw new Error("Output unavailable");
	const lines = Array.from(
		{ length: 240 },
		(_, line) => `Route ${line + 1} / 240   checked stops, distances and links`,
	);
	lines.push(
		i % 29 === 6
			? "Failed · missing reference in route 7"
			: "240 routes checked",
	);
	return [{ kind: "text" as const, text: lines.join("\n") }];
}
const report = `### Route checks

The north and south walks share a trailhead. The east loop starts at the old ferry landing.

| Trail | Length | Stops |
| --- | ---: | ---: |
| North cliffs | 8 km | 6 |
| Dune path | 3 km | 2 |
| East loop | 5 km | 4 |

\`\`\`ts
function total(stages: Stage[]) {
  return stages.reduce((sum, stage) => sum + stage.km, 0);
}
\`\`\`

- Keep the short route first.
- Label seasonal diversions.
- Check links after exporting the guide.`;

function history(i: number): Turn {
	const minutes = (2000 - i) * 12 + 110;
	const n =
		i % 101 === 0 ? 500 : i % 4 === 0 ? 0 : i % 7 === 0 ? 68 : (i * 17) % 12;
	const items: Item[] = [
		message(
			"start",
			"user",
			minutes,
			[
				"How long is this walk?",
				"Check the map references.",
				"Compare these routes for the index.",
				"Prepare the next chapter.",
			][i % 4],
		),
		...steps(n),
	];
	if (i % 19 === 0)
		items.push({
			kind: "notice",
			id: "cut",
			atMs: null,
			text: "Cut off",
			error: true,
		});
	else
		items.push(
			message(
				"end",
				"agent",
				minutes - 2,
				i % 5 === 0
					? Array.from({ length: 4 }, (_, j) =>
							report.replace("Route checks", `Section ${i + 1}.${j + 1}`),
						).join("\n\n")
					: i % 3 === 0
						? "Done."
						: `Stage **${i + 1}** has two landmarks and a return path along the water.`,
			),
		);
	return { id: `t${i}`, items };
}
export function sample(): Turn[] {
	return [
		...Array.from({ length: 6 }, (_, i) => history(1984 + i)),
		{
			id: "notes",
			items: [
				message(
					"start",
					"user",
					68,
					"Prepare the walking guide for the coast. Check the routes and the print layout before we send it out.",
				),
				message(
					"draft",
					"agent",
					64,
					"I split the guide into six short walks and a foldout map.",
				),
				message(
					"ask",
					"agent",
					62,
					"Check that each trailhead matches its marker on the map.",
					maps,
				),
				message(
					"response",
					maps,
					46,
					"I found two names for the same landing. The station sign says **East Pier**.",
				),
				message("peer2", maps, 46, "The other eleven markers match."),
				...steps(54),
				message(
					"update",
					"agent",
					25,
					"I updated the route index and sent the corrected names to <rig:chat/print>.",
				),
				message(
					"fix",
					"user",
					18,
					"Keep the old name in the index too. What still needs checking?",
				),
				...steps(5).map((s) => ({ ...s, id: `b${s.id}` })),
				message(
					"status",
					"agent",
					9,
					"The index now points both names to East Pier. Three checks remain.\n\n| Section | Check |\n| --- | --- |\n| North cliffs | Verify the tide note |\n| East Pier | Check the map legend |\n| Dune path | Confirm the return distance |",
				),
				message(
					"follow",
					maps,
					5,
					"The new legend fits at print size. I checked the folded copy too.",
				),
				{
					kind: "step",
					id: "running",
					atMs: null,
					label: "npm test -- routes",
					action: "command",
					state: "running",
				},
			],
		},
	];
}
export const reply =
	"The three checks passed. I updated the printable guide with the corrected distances and both names for the landing.";
export function update(turn: Turn, count: number): Turn {
	const items = turn.items.slice(0, -1);
	const complete = count >= reply.length;
	items.push({
		kind: "step",
		id: "running",
		atMs: null,
		label: "npm test -- routes",
		action: "command",
		state: "completed",
		exitCode: 0,
	});
	items.push({
		...message("latest", "agent", 0, reply.slice(0, count)),
		writing: !complete,
	} as Item);
	return { ...turn, items };
}
export function historyPage(end: number) {
	const length = Math.min(24, end);
	return Array.from({ length }, (_, i) => history(end - length + i));
}
export function scene(mode: string | null): Turn[] {
	if (mode === "empty") return [];
	if (mode === "maps" || mode === "print")
		return [
			{
				id: mode,
				items:
					mode === "maps"
						? [
								message(
									"start",
									guide,
									62,
									"Check that each trailhead matches its marker on the map.",
								),
								message(
									"response",
									"agent",
									46,
									"I found two names for the same landing. The station sign says **East Pier**.",
								),
								message(
									"peer2",
									"agent",
									46,
									"The other eleven markers match.",
								),
								message(
									"follow",
									"agent",
									5,
									"The new legend fits at print size. I checked the folded copy too.",
								),
							]
						: [
								message(
									"layout",
									"agent",
									8,
									"The foldout fits on one sheet. The print proof is ready.",
								),
							],
			},
		];
	if (mode === "all") return Array.from({ length: 2000 }, (_, i) => history(i));
	if (mode === "commands")
		return [
			{
				id: "commands",
				items: [
					message("first", "user", 32, "Run the full route checks."),
					...steps(500, true),
					message(
						"last",
						"agent",
						1,
						"The checks finished. Several references need attention.",
					),
				],
			},
		];
	if (mode === "extras")
		return [
			{
				id: "extra",
				items: [
					{
						kind: "notice",
						id: "compact",
						text: "Context compacted",
						atMs: null,
					},
					{
						kind: "step",
						id: "missing",
						atMs: null,
						action: "tool",
						label: "Look up timetables",
						state: "failed",
					},
					{
						kind: "message",
						id: "image",
						from: "user",
						parts: [{ kind: "image", label: "Map" }],
						atMs: null,
					},
					{
						kind: "notice",
						id: "cut",
						text: "Cut off",
						error: true,
						atMs: null,
					},
				],
			},
		];
	return sample();
}
