import { marked, type Token } from "marked";
import { Fragment, memo, type ReactNode } from "react";
import { openMode } from "../dashboard/contract";
import { Open } from "../dashboard/TeamCard";
import { full as exact } from "../date";
import { ChatLink } from "../Previews";
import { Reference } from "../reference";
import { Delivered } from "../writing/Mail";
import type { Item, Part, ReaderProps, Message as Speech } from "./contract";
import { peer } from "./contract";
import { edge, useStream } from "./Stream";

type Links = Pick<ReaderProps, "links" | "open">;
function AgentMarkdown({
	text,
	writing,
	...links
}: Links & { text: string; writing: boolean }) {
	const { shown, live } = useStream(text, writing);
	return <Markdown {...links} text={shown} live={live} />;
}
export const Markdown = memo(function Markdown({
	text,
	figure,
	live,
	links,
	open,
}: Links & {
	text: string;
	live?: boolean;
	figure?: (html: string) => ReactNode;
}) {
	function render(tokens: Token[], tail = false): ReactNode {
		// Tokens have no persistent IDs. Their positions refer only to this source.
		return Array.from(tokens.entries(), ([offset, t]) => (
			<Fragment key={offset}>
				{element(t, tail && offset === tokens.length - 1)}
			</Fragment>
		));
	}
	function element(t: Token, tail: boolean): ReactNode {
		const children = () =>
			"tokens" in t && t.tokens
				? render(t.tokens, tail)
				: "text" in t
					? tail && t.type === "text"
						? edge(t.text)
						: t.text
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
				if (
					figure &&
					(t.lang === "rig-html" || t.lang === "rig-html interactive")
				)
					return figure(t.text);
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
			case "image":
				return <ChatLink raw={t.raw} href={t.href} alt={t.text} />;
			case "link": {
				if (!t.href.startsWith("rig:"))
					return (
						<ChatLink raw={t.raw} href={t.href}>
							{children()}
						</ChatLink>
					);
				const target = links[t.href];
				if (!target) return t.raw;
				return (
					<Open target={target} open={open}>
						<Reference
							target={target}
							state={target.kind === "conversation" ? target : undefined}
						>
							{t.text === t.href ? target.name : children()}
						</Reference>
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
	// A deeply nested file must not take down the editor that opened it.
	try {
		return render(marked.lexer(text, { breaks: true, gfm: true }), live);
	} catch {
		return <pre>{text}</pre>;
	}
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
function Transfer({ link }: { link: import("./transfers").TransferLink }) {
	return (
		<button
			type="button"
			className="read-transfer"
			data-picked={link.picked || undefined}
			data-report={link.report || undefined}
			onClick={(event) => link.follow(openMode(event))}
			onAuxClick={(event) => {
				if (event.button === 1) link.follow("background");
			}}
		>
			<span aria-hidden="true">
				{link.label === "Worker finished" ? "✓" : "✉"}
			</span>
			<span>
				{link.label}{" "}
				<b>
					<bdi>{link.name}</bdi> ↗
				</b>
				{link.reason && (
					<small>
						<strong>{link.reason}</strong>
					</small>
				)}
				{link.text && <small>{link.text}</small>}
			</span>
		</button>
	);
}
export function Message({
	item,
	first,
	label,
	links,
	open,
}: Links & { item: Item & Speech; first: boolean; label: string }) {
	const { parts } = item;
	if (item.transfer) return <Transfer link={item.transfer} />;
	if (item.cards || item.provisional) {
		const raw = parts.map((p) => (p.kind === "text" ? p.text : "")).join("\n");
		return (
			<>
				<Delivered
					transfer={(id) => {
						const link = item.transfers?.[id];
						return link && <Transfer key={id} link={link} />;
					}}
					cards={item.cards}
					raw={raw}
					links={links}
					open={open}
				/>
				{Array.from(
					parts.entries(),
					([i, part]) =>
						part.kind === "image" && <Attachment key={i} part={part} />,
				)}
			</>
		);
	}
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
						<Reference target={to} state={to} />
					</Open>
				</div>
			)}
			{Array.from(parts.entries(), ([i, part]) =>
				part.kind === "image" ? (
					<Attachment key={i} part={part} />
				) : item.from === "agent" ? (
					<AgentMarkdown
						writing={!!item.writing}
						key={i}
						text={part.text}
						links={links}
						open={open}
					/>
				) : (
					<Markdown key={i} text={part.text} links={links} open={open} />
				),
			)}
		</div>
	);
}
