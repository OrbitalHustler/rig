import { type ReactNode, useId } from "react";
import { Badge } from "./dashboard/Badge";
import type {
	DashboardSnapshot,
	Conversation as State,
} from "./dashboard/contract";
import { nameOf, outline } from "./tree";
import type { Conversation, Page } from "./workspace";
import "./directory.css";

export const emptySearch = {
	text: "",
	from: "",
	through: "",
	everywhere: false,
};
type Search = typeof emptySearch;

export function SearchBar({
	query,
	change,
	space,
	count,
	actions,
	newId,
}: {
	query: Search;
	change: (q: Search) => void;
	space?: string;
	count: number;
	actions: ReactNode;
	newId: string;
}) {
	const dateId = useId();
	const range =
		query.from && query.through
			? query.from === query.through
				? query.from
				: `${query.from} – ${query.through}`
			: query.from
				? `From ${query.from}`
				: query.through
					? `Through ${query.through}`
					: "Any date";
	return (
		<div className="past-find">
			<input
				type="search"
				aria-label="Find a conversation"
				placeholder="Name, #, node or last words"
				value={query.text}
				onChange={(e) => change({ ...query, text: e.target.value })}
			/>
			<button type="button" popoverTarget={dateId}>
				{range}
			</button>
			<div id={dateId} className="quiet-menu date-menu" popover="auto">
				<label>
					From{" "}
					<input
						type="date"
						value={query.from}
						max={query.through}
						onChange={(e) => change({ ...query, from: e.target.value })}
					/>
				</label>
				<label>
					Through{" "}
					<input
						type="date"
						value={query.through}
						min={query.from}
						onChange={(e) => change({ ...query, through: e.target.value })}
					/>
				</label>
				<button
					type="button"
					onClick={() => change({ ...query, from: "", through: "" })}
				>
					Clear dates
				</button>
			</div>
			<button type="button" popoverTarget={newId}>
				+ New
			</button>
			<div id={newId} popover="auto" className="quiet-menu new-menu">
				{actions}
			</div>
			{space && (
				<button
					type="button"
					aria-pressed={query.everywhere}
					onClick={() => change({ ...query, everywhere: !query.everywhere })}
				>
					{query.everywhere ? `Search in ${space}` : "Search everywhere"}
				</button>
			)}
			<span role="status">
				{count} {count === 1 ? "conversation" : "conversations"}
			</span>
		</div>
	);
}
const month = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });
const time = new Intl.DateTimeFormat("en-GB", {
	hour: "2-digit",
	minute: "2-digit",
});
const weekday = new Intl.DateTimeFormat("en", { weekday: "long" });
const short = new Intl.DateTimeFormat("en-GB", {
	month: "short",
	day: "numeric",
});
const date = new Intl.DateTimeFormat("en-GB", {
	month: "short",
	day: "numeric",
	year: "numeric",
});
function day(d: Date) {
	return [
		d.getFullYear(),
		String(d.getMonth() + 1).padStart(2, "0"),
		String(d.getDate()).padStart(2, "0"),
	].join("-");
}

function highlight(text: string, hits: Set<number>, clip = false) {
	const result: ReactNode[] = [];
	let i = clip && hits.size ? Math.max(0, Math.min(...hits) - 20) : 0;
	if (i) result.push("…");
	while (i < text.length) {
		const start = i,
			marked = hits.has(i++);
		while (i < text.length && hits.has(i) === marked) i++;
		const part = text.slice(start, i);
		result.push(marked ? <mark key={start}>{part}</mark> : part);
	}
	return result;
}
function match(fields: string[], words: string[]) {
	const hits = fields.map(() => new Set<number>());
	const lower = fields.map((f) => f.toLowerCase());
	for (const word of words) {
		const field = /^#\d+$/.test(word)
			? lower[1] === word
				? 1
				: -1
			: lower.findIndex((f) => f.includes(word));
		if (word.startsWith("#") && field < 0) return;
		if (field >= 0) {
			const start = lower[field].indexOf(word);
			for (let i = start; i < start + word.length; i++) hits[field].add(i);
		} else {
			// Allow skipped letters only in a name, never in the closing words.
			let at = -1;
			for (const letter of word) {
				at = lower[0].indexOf(letter, at + 1);
				if (at < 0) return;
				hits[0].add(at);
			}
		}
	}
	return fields.map((s, i) => highlight(s, hits[i], i === 3));
}

export function directory(
	rows: Conversation[],
	pages: Page[],
	snapshot: DashboardSnapshot | null,
	q: Search,
) {
	const live = new Set(pages.map((p) => p.id));
	const tree = outline(
		[...(snapshot?.formerNodes ?? []), ...pages],
		new Set<number>(),
	);
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const week = new Date(today);
	week.setDate(today.getDate() - ((today.getDay() + 6) % 7));
	const words = q.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
	return rows
		.flatMap((row) => {
			const last = snapshot?.lastTurns?.[String(row.number)];
			const at = last?.at;
			const when = at != null ? new Date(at * 1000) : undefined;
			const key = when && day(when);
			if (
				(q.from && (!key || key < q.from)) ||
				(q.through && (!key || key > q.through))
			)
				return [];
			const heading = !when
				? "Date unknown"
				: when >= today
					? "Today"
					: when >= week
						? "This week"
						: month.format(when);
			const earlier = new Set(row.stretches?.map((s) => s.node));
			for (const id of row.nodes) earlier.delete(id);
			const nodes =
				[...row.nodes, ...earlier]
					.map((id) => {
						if (!tree.byId.has(id)) return "Put away";
						const path = [id, ...tree.ancestors(id)]
							.reverse()
							.map((n) => tree.byId.get(n))
							.filter((p) => p !== undefined)
							.map(nameOf)
							.join(" › ");
						if (earlier.has(id)) return `Earlier · ${path}`;
						return live.has(id) ? path : `${path} · Put away`;
					})
					.join(" · ") || "No node";
			const fields = match(
				[
					row.name || (row.provider === "codex" ? "Codex" : "Claude"),
					row.number === null ? "" : `#${row.number}`,
					nodes,
					last?.reply?.replace(/\s+/g, " ") ?? "",
				],
				words,
			);
			return fields ? [{ row, when, at: at ?? 0, heading, fields }] : [];
		})
		.sort((a, b) => b.at - a.at);
}
export function PastDetail({
	item,
	state,
	id,
	status,
}: {
	item: ReturnType<typeof directory>[number];
	state?: State;
	status?: string;
	id: string;
}) {
	const { row, fields, when, heading } = item;
	const [name, number, nodes, reply] = fields;
	return (
		<>
			<span className="past-badge" title={status}>
				<Badge
					row={
						state ?? { id: String(row.number ?? row.key), agent: row.provider }
					}
				/>
			</span>
			<span className="past-copy" id={id}>
				<span className="past-title">
					<bdi>{name}</bdi>
					<span>{number}</span>
					{row.imported && <span>Linked</span>}
					<bdi>{nodes}</bdi>
				</span>
				<span className="past-words">
					{row.provider === "claude" ? `Herdr ↗ · ${row.profile}` : reply}
				</span>
			</span>
			{when && (
				<time title={when.toLocaleString()} dateTime={when.toISOString()}>
					{(heading === "Today"
						? time
						: heading === "This week"
							? weekday
							: when.getFullYear() === new Date().getFullYear()
								? short
								: date
					).format(when)}
				</time>
			)}
		</>
	);
}
