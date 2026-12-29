import { useEffect, useState } from "react";
import { Conversation as Reader } from "../conversation/Conversation";
import { peopleLinks, type Turn } from "../conversation/contract";
import { detail, guide, now } from "../conversation/examples";
import { Badge } from "../dashboard/Badge";
import type { Conversation, Navigate, Target } from "../dashboard/contract";
import { urgency } from "../dashboard/generated";
import { attention } from "../dashboard/groups";
import { Open } from "../dashboard/TeamCard";
import { FileExample } from "../nodes/files-example";
import { page } from "../nodes/inside";
import { type Launch, NodePage, type Start } from "../nodes/NodePage";
import { Nodes } from "../nodes/Nodes";
import { Permission } from "../writing/Composer";
import type { Request } from "../writing/contract";
import { useExample } from "../writing/example";
import { type Approvals, Beside } from "./Beside";
import { chat, key } from "./related";

const node = { id: "walks", name: "Coastal walks" };
const parent = { id: "books", name: "Field guides" };
const tree = [
	{ ...parent, parent: null, tasks: 0 },
	{ ...node, parent: parent.id, tasks: 3 },
];
function person(
	id: string,
	name: string,
	text: string,
	pilot?: string,
	watches: string[] = [],
): Conversation {
	return {
		...guide,
		id,
		name,
		pilot,
		watches,
		since: now - 180 - Number(id.replace(/\D/g, "") || 5) * 50,
		line: { kind: "reply", text },
		...(watches.length
			? { activity: "Asleep", section: "Asleep", reason: "Asleep" }
			: {}),
	};
}
const people = [
	person(
		"1",
		"Map review",
		"Checking the route from East Pier to the cliffs.",
		guide.id,
		["2"],
	),
	person("2", "Route index", "Matching signs to the route index.", "1", ["3"]),
	person("3", "Map legend", "Comparing the two print sizes.", "2", ["23"]),
	person("23", "Print colours", "Checking the colour profiles.", "3", ["maps"]),
	{
		...person(
			"maps",
			"Map checks",
			"Check the route links before printing.",
			"23",
		),
		agent: "claude" as const,
	},
	person("4", "Proof cover", "Two colour samples are ready.", "1"),
	person("5", "Walk distances", "Remeasuring the steepest paths.", guide.id),
	person("6", "Ferry timetable", "Checking the last two crossings.", guide.id),
	person(
		"7",
		"Winter routes",
		"Adding a note for the closed footbridge.",
		guide.id,
	),
	person("8", "Index terms", "Looking for names that changed.", guide.id),
	person(
		"9",
		"Second proof",
		"Reviewing the changes from the first proof.",
		guide.id,
	),
	...[
		"Cost",
		"Date",
		"Weather",
		"Tide",
		"Access",
		"Print",
		"Delivery",
		"Price",
		"Schedule",
	].map((n, i) =>
		person(
			String(i + 10),
			`${n} watcher`,
			"Waiting for the next field guide update.",
			undefined,
			[guide.id],
		),
	),
	person("print", "Print layout", "The foldout fits on one sheet."),
	...["Tide tables", "Station signs", "Old maps", "Winter opening"].map(
		(n, i) =>
			person(String(i + 30), n, "Reviewing notes from the previous edition."),
	),
];

const permission: Extract<Request, { kind: "command" }> = {
	kind: "command",
	key: "links",
	command:
		"node scripts/check-links.mjs --guide coastal --include-redirects --report reports/links.json",
	cwd: "/work/coastal",
	accept: true,
};
const others = people.slice(-5);
function turns(row: Conversation): Turn[] {
	return [
		{
			id: "team",
			items: [
				{
					kind: "message",
					id: "request",
					from: "user",
					parts: [
						{
							kind: "text",
							text: `Work on **${row.name}** for the coastal guide. Check [Coastal walks](rig:node/walks).`,
						},
					],
					atMs: (now - 1800) * 1000,
				},
				{
					kind: "message",
					id: "reply",
					from: "agent",
					parts: [{ kind: "text", text: row.line?.text ?? row.reason }],
					atMs: (now - 240) * 1000,
				},
				{
					kind: "message",
					id: "sources",
					from: "agent",
					parts: [
						{
							kind: "text",
							text:
								"Related notes\n\n" +
								others
									.filter((p) => p.id !== row.id)
									.map((p) => `- [${p.name}](rig:chat/${p.id})`)
									.join("\n"),
						},
					],
					atMs: (now - 120) * 1000,
				},
			],
		},
	];
}
const history = [
	"First edition",
	"Survey records",
	"Retired footpaths",
	"Old route labels",
].map(
	(name, i): Conversation => ({
		...person(`old${i}`, name, "Checked against the field notes."),
		nodes: i === 3 ? [[parent]] : [[parent, node]],
		since: now - [2, 3, 10, 1][i] * 86400,
		section: "Done recently",
		activity: "Done",
		reason: "Done",
	}),
);
export function TeamPreview({
	inside = false,
	files = false,
}: {
	inside?: boolean;
	files?: boolean;
}) {
	const initial = inside ? page(node) : chat(guide);
	const [index, list] = useState(false);
	const [starts, save] = useState<Start[]>([]);
	const launch: Launch = async (request, check) => {
		const found = starts.find((s) => s.key === request.key);
		if (check && !found) return null;
		if (!found) {
			if (location.hash === "#deleted")
				return {
					refused: "This node was deleted. Your message has not been sent.",
				};
			if (location.hash === "#refused")
				return {
					refused: "Codex refused to start. Your message has not been sent.",
				};
			if (
				location.hash === "#pending" &&
				!request.acknowledged.includes("earlier")
			)
				return { pending: ["earlier"] };
			save((old) => [request, ...old]);
			if (location.hash === "#lost") return null;
		}
		return { started: chat(started(found ?? request)) };
	};
	function started(s: Start): Conversation {
		return {
			...guide,
			id: s.key,
			name: s.text.trim().split(/\s+/).slice(0, 6).join(" ").slice(0, 60),
			nodes: s.node === node.id ? [[parent, node]] : [[parent]],
			since: now,
			line: { kind: "task", text: s.text },
		};
	}
	const demo = useExample("questions");
	const [request, setRequest] = useState<Request | undefined>(permission);
	const [news, update] = useState(false);
	const [last, notify] = useState("");
	const [tabs, visit] = useState([initial]);
	const [current, show] = useState(initial);
	useEffect(() => {
		function change() {
			if (location.hash === "#news") update(true);
			if (location.hash === "#replace")
				setRequest({
					...permission,
					key: crypto.randomUUID(),
					command: "node scripts/check-links.mjs --guide inland",
				});
		}
		window.addEventListener("hashchange", change);
		return () => window.removeEventListener("hashchange", change);
	}, []);
	const count = demo.cards?.groups.flatMap((g) => g.questions).length ?? 0;
	const main: Conversation = {
		...demo.conversation,
		nodes: [[parent, node]],
		questions: count,
		...(count && demo.conversation.activity === "Working"
			? { section: "Your turn", reason: "Needs an answer" }
			: {}),
	};
	const rows = [
		...starts.map(started),
		...history,
		main,
		...people.map((p): Conversation => {
			if (p.id === "1") return { ...p, nodes: [[parent, node]] };
			if (p.id === "print") return { ...p, nodes: [[parent]] };
			if (p.id === "8")
				return {
					...p,
					activity: "Finished",
					section: "Member",
					reason: "Finished",
					line: { kind: "reply", text: "Names checked." },
				};
			if (p.id === "maps" && request)
				return {
					...p,
					activity: "Waiting",
					section: "Your turn",
					reason: "Asks permission",
				};
			if (news && p.id === "9")
				return {
					...p,
					section: "Your turn",
					reason: "Needs an answer",
					questions: 1,
					line: { kind: "reply", text: "Can I send the proof to the printer?" },
				};
			return p;
		}),
	];
	const targets = peopleLinks(rows);
	targets["rig:node/walks"] = { kind: "node", ...node };
	function writing(id: string): Approvals | undefined {
		if (id === guide.id) return demo.writing;
		if (id !== "maps" || !request) return;
		return {
			requests: [request],
			work: { kind: "running", turn: "t" },
			act(who, action) {
				if (who !== id || action.kind !== "answer") return;
				setRequest((current) =>
					current?.key === action.key ? undefined : current,
				);
			},
		};
	}
	const navigate: Navigate = (target, mode) => {
		visit((old) =>
			old.some((t) => key(t) === key(target)) ? old : [...old, target],
		);
		if (mode === "background") notify(`Background tab · ${target.name}`);
		else {
			notify("");
			list(false);
			show(target);
		}
	};
	function render(target: Target, open: Navigate, middle = false) {
		if (target.kind === "node")
			return (
				<NodePage
					node={target}
					open={open}
					launch={middle ? launch : undefined}
				>
					{middle && files && target.id === node.id ? (
						<FileExample />
					) : target.id === node.id ? (
						<>
							<p>Six walks, a foldout map and the winter diversions.</p>
							<p>
								□ Check the route names with{" "}
								<Open target={chat(main)} open={open}>
									<Badge row={main} />
									Coastal field guide
								</Open>
								.
							</p>
							<p>
								□ Mark the last ferry home.{" "}
								<Open target={chat(people[0])} open={open}>
									Map review
								</Open>
							</p>
							<p>
								□ Compare the cover with{" "}
								<Open target={chat(history[0])} open={open}>
									First edition
								</Open>
								.
							</p>
						</>
					) : (
						<p>
							Next edition ·{" "}
							<Open target={page(node)} open={open}>
								Coastal walks
							</Open>
						</p>
					)}
				</NodePage>
			);
		if (target.id === guide.id)
			return (
				<Reader
					{...demo}
					conversation={main}
					open={open}
					links={targets}
					now={now}
					detail={detail}
				/>
			);
		const row = rows.find((r) => r.id === target.id);
		if (!row) return <p>Conversation unavailable</p>;
		const pending = writing(row.id);
		const first = starts.find((s) => s.key === row.id);
		const transcript: Turn[] = first
			? [
					{
						id: "new",
						items: [
							{
								id: "first",
								kind: "message",
								from: "user",
								parts: [{ kind: "text", text: first.text }],
								atMs: now * 1000,
							},
						],
					},
				]
			: turns(row);
		return (
			<div className="peer-reading">
				<Reader
					conversation={row}
					turns={transcript}
					now={now}
					links={targets}
					detail={detail}
					open={open}
				/>
				{pending?.requests.map((r) => (
					<Permission
						key={r.key}
						request={r}
						disabled={row.watch !== "current"}
						act={(action) => pending.act(row.id, action)}
					/>
				))}
			</div>
		);
	}
	return (
		<>
			{index && (
				<Nodes
					snapshot={{
						tree,
						// Mirror the synthetic team’s known links only in its Nodes fixture.
						people: urgency.flatMap((section) =>
							rows
								.filter(
									(r) =>
										r.section === section &&
										r.activity !== "Done" &&
										(r.nodes.length || !r.pilot || attention(r)),
								)
								.map((r) => ({
									...r,
									nodes: r.nodes.length
										? r.nodes.flatMap((p) => p.slice(-1).map((n) => n.id))
										: r.pilot
											? [node.id]
											: [],
								})),
						),
					}}
					open={(target, mode) => {
						navigate(target, mode === "background" ? "background" : "middle");
						if (mode === "compose")
							requestAnimationFrame(() =>
								document
									.querySelector<HTMLTextAreaElement>(
										".pair:not([hidden] *) .node-start textarea",
									)
									?.focus(),
							);
					}}
				/>
			)}
			{tabs.map((target) => {
				const row =
					target.kind === "conversation" &&
					rows.find((r) => r.id === target.id);
				return (
					<div key={key(target)} hidden={index || key(target) !== key(current)}>
						{row || target.kind === "node" ? (
							<Beside
								middle={
									row || {
										node: target,
										path: target.id === node.id ? [parent] : [],
										ended: target.id === node.id ? ["print", "old3"] : [],
										index: () => list(true),
									}
								}
								rows={rows}
								cwd={row && row.id === guide.id ? "/work/coastal" : undefined}
								now={now}
								writing={writing}
								navigate={navigate}
								render={render}
							/>
						) : (
							render(target, navigate)
						)}
					</div>
				);
			})}
			<div className="side-tabs">
				{last}
				{tabs.map((t) => (
					<button
						type="button"
						key={key(t)}
						aria-current={key(t) === key(current)}
						onClick={() => {
							list(false);
							show(t);
							notify("");
						}}
					>
						{t.name}
					</button>
				))}
			</div>
		</>
	);
}
