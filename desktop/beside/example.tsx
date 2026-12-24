import { useEffect, useState } from "react";
import { Conversation as Reader } from "../conversation/Conversation";
import { peopleLinks, type Turn } from "../conversation/contract";
import { detail, guide, now } from "../conversation/examples";
import type { Conversation, Navigate, Target } from "../dashboard/contract";
import { Open } from "../dashboard/TeamCard";
import { Permission } from "../writing/Composer";
import type { Request, Writing } from "../writing/contract";
import { useExample } from "../writing/example";
import { Beside } from "./Beside";
import { chat, key } from "./related";

const node = { id: "walks", name: "Coastal walks" };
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
							text: `Work on **${row.name}** for the coastal guide. Check the previous edition.`,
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
export function TeamPreview() {
	const demo = useExample("questions");
	const [request, setRequest] = useState<Request | undefined>(permission);
	const [news, update] = useState(false);
	const [last, notify] = useState("");
	const [tabs, visit] = useState([chat(guide)]);
	const [current, show] = useState(chat(guide));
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
		nodes: [[node]],
		questions: count,
		...(count && demo.conversation.activity === "Working"
			? { section: "Your turn", reason: "Needs an answer" }
			: {}),
	};
	const rows = [
		main,
		...people.map((p): Conversation => {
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
	function writing(id: string): Writing | undefined {
		if (id === guide.id) return demo.writing;
		if (id !== "maps" || !request) return;
		return {
			requests: [request],
			work: { kind: "running", turn: "t" },
			draft: "",
			queued: 0,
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
			show(target);
		}
	};
	function render(target: Target, open: Navigate) {
		if (target.kind === "node")
			return (
				<div className="side-node">
					<h2>{target.name}</h2>
					<p>Six walks, a foldout map and the winter diversions.</p>
					<Open target={chat(main)} open={open}>
						Coastal field guide
					</Open>
				</div>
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
		return (
			<div className="peer-reading">
				<Reader
					conversation={row}
					turns={turns(row)}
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
			{tabs.map((target) => {
				const row =
					target.kind === "conversation" &&
					rows.find((r) => r.id === target.id);
				return (
					<div key={key(target)} hidden={key(target) !== key(current)}>
						{row ? (
							<Beside
								middle={row}
								rows={rows}
								cwd={row.id === guide.id ? "/work/coastal" : undefined}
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
