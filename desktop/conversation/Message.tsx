import { marked, type Token } from "marked";
import { Fragment, memo, type ReactNode } from "react";
import { Badge } from "../dashboard/Badge";
import { Open } from "../dashboard/TeamCard";
import type { Item, Part, ReaderProps, Message as Speech } from "./contract";
import { peer } from "./contract";

type Links = Pick<ReaderProps, "links" | "open">;
const Markdown = memo(function Markdown({
	text,
	links,
	open,
}: Links & { text: string }) {
	function render(tokens: Token[]): ReactNode {
		// Tokens have no persistent IDs. Their positions refer only to this source.
		return Array.from(tokens.entries(), ([offset, t]) => (
			<Fragment key={offset}>{element(t)}</Fragment>
		));
	}
	function element(t: Token): ReactNode {
		const children = () =>
			"tokens" in t && t.tokens
				? render(t.tokens)
				: "text" in t
					? t.text
					: t.raw;
		switch (t.type) {
			case "space":
				return null;
			case "paragraph":
				return <p>{children()}</p>;
			case "heading":
				return <h3>{children()}</h3>;
			case "br":
				return <br />;
			case "hr":
				return <hr />;
			case "blockquote":
				return <blockquote>{children()}</blockquote>;
			case "em":
				return <em>{children()}</em>;
			case "strong":
				return <strong>{children()}</strong>;
			case "del":
				return <del>{children()}</del>;
			case "codespan":
				return <code>{t.text}</code>;
			case "code":
				return (
					<pre>
						<code>{t.text}</code>
					</pre>
				);
			case "list":
				return t.ordered ? (
					<ol start={Number(t.start)}>{render(t.items)}</ol>
				) : (
					<ul>{render(t.items)}</ul>
				);
			case "list_item":
				return <li>{children()}</li>;
			case "table": {
				const cells = (row: { tokens: Token[] }[], Cell: "th" | "td") =>
					Array.from(row.entries(), ([i, c]) => (
						<Cell key={i}>{render(c.tokens)}</Cell>
					));
				return (
					<div className="read-table">
						<table>
							<thead>
								<tr>{cells(t.header, "th")}</tr>
							</thead>
							<tbody>
								{Array.from(
									(t.rows as { tokens: Token[] }[][]).entries(),
									([i, row]) => (
										<tr key={i}>{cells(row, "td")}</tr>
									),
								)}
							</tbody>
						</table>
					</div>
				);
			}
			case "link": {
				const target = links[t.href];
				if (!target || !t.href.startsWith("rig:")) return t.raw;
				return (
					<Open target={target} open={open}>
						{target.kind === "conversation" && <Badge row={target} />}
						{t.text === t.href ? target.name : children()}
					</Open>
				);
			}
			case "text":
			case "escape":
				return children();
			default:
				return t.raw;
		}
	}
	return render(marked.lexer(text, { breaks: true, gfm: true }));
});

export function Attachment({
	part,
}: {
	part: Extract<Part, { kind: "image" }>;
}) {
	return part.source &&
		/^data:image\/(png|jpeg|webp|gif);base64,/i.test(part.source) ? (
		<img src={part.source} alt={part.label} width="240" height="150" />
	) : (
		<span>{part.label} · Image unavailable</span>
	);
}
const exact = new Intl.DateTimeFormat("en-GB", {
	weekday: "long",
	day: "numeric",
	month: "long",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	timeZoneName: "short",
});
export function age(now: number, ms: number | null) {
	if (ms === null) return "";
	const minutes = Math.floor((now - ms / 1000) / 60);
	if (minutes < 1) return "now";
	if (minutes < 60) return `${minutes} min`;
	if (minutes < 1440)
		return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
	const days = Math.floor(minutes / 1440);
	return days === 1 ? "1 day" : `${days} days`;
}
export function Time({ at, label }: { at: number | null; label: string }) {
	return at !== null && label ? (
		<time dateTime={new Date(at).toISOString()} data-tip={exact.format(at)}>
			{label}
		</time>
	) : null;
}
export function Message({
	item,
	first,
	label,
	links,
	open,
}: Links & { item: Item & Speech; first: boolean; label: string }) {
	const { parts } = item;
	const from =
		typeof item.from === "string" ? undefined : peer(links, item.from.id);
	const to = item.to && peer(links, item.to.id);
	return (
		<div
			className="read-message"
			data-voice={typeof item.from === "string" ? item.from : "peer"}
			data-writing={item.writing}
			data-sent={!!to}
		>
			<Time at={item.atMs} label={label} />
			{first && from && (
				<div className="read-by">
					<Open
						target={{ kind: "conversation", id: from.id, name: from.name }}
						open={open}
					>
						{from.name}
					</Open>
				</div>
			)}
			{to && (
				<div className="read-by">
					To{" "}
					<Open
						target={{ kind: "conversation", id: to.id, name: to.name }}
						open={open}
					>
						<Badge row={to} />
						{to.name}
					</Open>
				</div>
			)}
			{Array.from(parts.entries(), ([i, part]) =>
				part.kind === "image" ? (
					<Attachment key={i} part={part} />
				) : (
					<Markdown key={i} text={part.text} links={links} open={open} />
				),
			)}
		</div>
	);
}

export function WaitingFor({
	row,
	links,
	open,
}: Links & { row: ReaderProps["conversation"] }) {
	const list = row.watches.flatMap((id) => peer(links, id) ?? []);
	if (!list.length) return null;
	return (
		<div className="wait-links">
			Waiting for{" "}
			{list.map((target) => (
				<Open key={target.id} target={target} open={open}>
					<Badge row={target} />
					{target.name}
				</Open>
			))}
		</div>
	);
}
