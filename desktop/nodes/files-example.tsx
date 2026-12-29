import { useRef, useState } from "react";
import { type HistoryRequests, PageHistory } from "../page-history";
import { Documents, type Item } from "./Documents";

const files: Item[] = [
	{
		name: "routes",
		items: [
			{
				name: "north-pier.md",
				text: "## North pier\n\nStart at the slipway beside the lifeboat station. Follow the blue markers past the cottages.\n\n### Low tide only\n\nTake the upper path when the causeway is covered.",
			},
			{
				name: "winter.md",
				text: "## Winter diversions\n\n- East beach via the old post road\n- Salt marsh via the boardwalk",
			},
		],
	},
	{
		name: "reviews",
		items: [
			{
				name: "map.md",
				text: "## Map review\n\nAll six route names match the new signs.",
			},
		],
	},
	{
		name: "evidence",
		items: [
			{
				name: "ferry.log",
				text: "09:15  North pier  departed\n17:30  South pier  scheduled",
			},
			{ name: "map.bin", unavailable: "Binary file. No preview available." },
		],
	},
	{
		name: "guide",
		items: [
			{
				name: "src",
				items: [
					{ name: "routes.ts", text: 'export const start = "North pier";' },
				],
			},
			{
				name: "README.md",
				text: "## Field guide\n\nRun the route checks before printing.",
			},
		],
	},
	{
		name: "archive",
		items: Array.from({ length: 30 }, (_, i) => ({
			name: `edition-${i + 1}.txt`,
			text: `Map proof ${i + 1}`,
		})),
	},
];
const earlier =
	"Six walks and a foldout map.\n\n## Before printing\n\nCheck the route names.";
const initial =
	"Six walks, a foldout map and the winter diversions. Start at the north pier and follow the coast to the old lighthouse.\n\n## Before printing\n\n- Check the route names with Map review.\n- Mark the last ferry home.\n- Compare the cover with the first edition.\n\n## Open question\n\nShould the winter route follow the boardwalk or the old post road?";
export function FileExample() {
	const [body, write] = useState(initial);
	const editor = useRef<HTMLTextAreaElement>(null);
	const page = {
		body,
		id: 1,
		title: "Coastal walks",
		revision: 2,
		parent: null,
	};
	const request = (async (
		command:
			| Parameters<HistoryRequests>[0]
			| { Version: { revision: number } }
			| { History: unknown },
	) => {
		if ("Version" in command)
			return command.Version.revision === 1
				? { ...page, revision: 1, body: earlier }
				: page;
		return {
			more: false,
			notes: [
				{
					rig: "maps",
					name: "Map review",
					number: 7,
					entry: {
						from: 0,
						to: 3,
						firstTurnId: "start",
						lastTurnId: "finish",
						fingerprint: "sample",
						timestampMs: Date.UTC(2026, 11, 28, 15, 15),
						body: "All six route names match the new signs. The winter route follows the boardwalk while the beach is closed.",
					},
				},
			],
			entries: [2, 1].map((revision) => ({
				id: 1,
				revision,
				time: Date.UTC(2026, 11, 28, 15, revision * 10),
				source: null,
				author: "You",
				reason: revision === 1 ? "Created" : "Edited",
			})),
		};
	}) as HistoryRequests;
	return (
		<Documents
			body={body}
			focus={() => editor.current?.focus()}
			items={files}
			history={(close) => (
				<PageHistory
					page={page}
					close={close}
					request={request}
					workspace={{
						canManage: true,
						drafts: { offline: false, flush: async () => true },
						bringBack: async () => {
							write(earlier);
							return true;
						},
					}}
				/>
			)}
		>
			<textarea
				aria-label="Markdown"
				style={{
					flex: 1,
					padding: 20,
					background: "transparent",
					font: "16px/1.6 system-ui",
					border: 0,
					resize: "none",
				}}
				ref={editor}
				value={body}
				onChange={(e) => write(e.target.value)}
			/>
		</Documents>
	);
}
