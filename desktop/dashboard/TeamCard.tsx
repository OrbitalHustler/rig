import { useState } from "react";
import { Marks } from "../marks";
import { Badge } from "./Badge";
import type {
	Click,
	Conversation,
	DashboardProps,
	NodeRef,
	Target,
} from "./contract";
import { attention, type Line, type Team } from "./groups";
import "./team.css";

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
export function excerpt(line: NonNullable<Conversation["line"]>) {
	const { text } = line;
	if (line.kind === "goal") return `Goal: ${text}`;
	if (line.kind === "task")
		return `${line.askedBy ? `${line.askedBy} asked` : "Asked"}: ${text}`;
	return Array.from(sentences.segment(text), (part) => part.segment)
		.slice(0, 2)
		.join("")
		.trim();
}

const full = new Intl.DateTimeFormat("en-GB", {
	weekday: "long",
	day: "numeric",
	month: "long",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	timeZoneName: "short",
});
export function clock(at: number) {
	return new Date(at * 1000).toLocaleTimeString("en-GB", {
		hour: "2-digit",
		minute: "2-digit",
	});
}
function age(now: number, since: number) {
	const min = Math.max(0, Math.floor((now - since) / 60));
	if (min < 1) return "now";
	if (min < 60) return `${min} min`;
	if (min < 1440)
		return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
	const days = Math.floor(min / 1440);
	return `${days} day${days === 1 ? "" : "s"}`;
}
export function Open({
	target,
	open,
	children,
	tip,
}: {
	target: Target;
	open: DashboardProps["open"];
	children: React.ReactNode;
	tip?: string;
}) {
	return (
		<a
			href={`#${target.kind}/${encodeURIComponent(target.id)}`}
			data-tip={tip ?? `Open ${target.name}`}
			aria-label={`Open ${target.name}`}
			onClick={(e) => {
				e.preventDefault();
				open(
					target,
					e.ctrlKey || e.metaKey
						? "background"
						: e.altKey
							? "middle"
							: undefined,
				);
			}}
			onAuxClick={(e) => {
				if (e.button === 1) {
					e.preventDefault();
					open(target, "background");
				}
			}}
		>
			{children}
		</a>
	);
}
function Paths({
	paths,
	tops,
	open,
}: {
	paths: NodeRef[][];
	tops: NodeRef[];
	open: DashboardProps["open"];
}) {
	const [all, setAll] = useState(false);
	const visible = paths.filter(
		(p) => tops.length !== 1 || p.length > 1 || p[0].id !== tops[0].id,
	);
	return (
		<div className="db-paths">
			{visible.slice(0, all ? undefined : 3).map((path) => {
				const last = path[path.length - 1];
				const names = path.map((n) => n.name);
				const short =
					tops.length === 1 && tops[0].id === path[0].id
						? names.slice(1)
						: names;
				return (
					<Open
						key={last.id}
						target={{ kind: "node", ...last }}
						open={open}
						tip={names.join(" / ")}
					>
						{(short.length > 3 ? [short[0], "…", last.name] : short).join(
							" / ",
						)}
					</Open>
				);
			})}
			{visible.length > 3 && (
				<button type="button" onClick={() => setAll(!all)} aria-expanded={all}>
					{all ? "Show fewer" : `${visible.length - 3} more nodes`}
				</button>
			)}
		</div>
	);
}

type Actions = Pick<DashboardProps, "now" | "open"> & {
	act?: (click: Click) => void;
};
export function reasonText(row: Pick<Conversation, "reason" | "questions">) {
	const count = row.questions;
	if (!count) return row.reason;
	const words = `${count} question${count === 1 ? "" : "s"}`;
	return row.reason === "Needs an answer" ? words : `${words} · ${row.reason}`;
}
function ConversationLine({
	line,
	tops,
	now,
	act,
	open,
}: { line: Line; tops: NodeRef[] } & Actions) {
	const { row, depth } = line;
	const { id, name, reason, watch, since, action, turn, history } = row;
	const words = row.line && excerpt(row.line);
	// Question cards already appear as a count in the reason.
	const mail = [...new Set(row.mail)].filter(
		(status) => !row.questions || status !== "Needs an answer",
	);
	const exact = since === null ? null : full.format(since * 1000);
	const stale =
		watch === "current"
			? null
			: watch === "catching up"
				? "Catching up"
				: `Not watching since ${clock(watch)}`;
	return (
		<div
			className="db-row"
			data-id={id}
			data-section={row.section}
			data-reason={reason}
			data-child={depth > 0}
			style={{ "--depth": Math.min(depth, 5) } as React.CSSProperties}
		>
			<div className="db-who">
				<Badge row={row} />
				<div className="db-meta">
					<div className="db-name">
						{row.agent === "rig" ? (
							<span tabIndex={-1}>{name}</span>
						) : (
							<Open
								target={{ kind: "conversation", id, name }}
								open={open}
								tip={[`Open ${name}`, reasonText(row), exact]
									.filter(Boolean)
									.join("\n")}
							>
								{name}
							</Open>
						)}
						<Marks target={{ kind: "conversation", id, name }} where="card" />
						{since !== null && (
							<time
								dateTime={new Date(since * 1000).toISOString()}
								data-tip={exact}
							>
								{age(now, since)}
							</time>
						)}
					</div>
					<Paths paths={line.paths} tops={tops} open={open} />
				</div>
			</div>
			<div className="db-what">
				<div className="db-status">
					{reason !== "Working" && (
						<span className="db-reason">{reasonText(row)}</span>
					)}
					{mail.length > 0 && (
						<span className="db-reason">{mail.join(" · ")}</span>
					)}
					{row.goal &&
						row.goal !== "Active" &&
						row.goal !== "Complete" &&
						row.goal !== reason && (
							<span className="db-goal">Goal {row.goal.toLowerCase()}</span>
						)}
					{stale && <span className="db-stale">{stale}</span>}
				</div>
				{words && (
					<div className="db-words" data-kind={row.line?.kind} data-tip={words}>
						{words}
					</div>
				)}
			</div>
			{act && action && turn && history && (
				<button
					type="button"
					// A press on the old result must not activate its replacement.
					key={JSON.stringify([turn, history, action])}
					className="db-action"
					aria-label={`${action} ${name}`}
					onClick={() => act({ id, turn, action, history })}
				>
					{action}
				</button>
			)}
		</div>
	);
}

export function TeamCard({
	team,
	tops,
	...actions
}: { team: Team; tops: NodeRef[] } & Actions) {
	const [all, setAll] = useState(false);
	const keep = new Set(
		team.lines.filter((l) => attention(l.row)).flatMap((l) => l.ancestors),
	);
	const compact = team.lines.filter(
		({ row }, i) => i <= 4 || attention(row) || keep.has(row.id),
	);
	const more = team.lines.length - compact.length;
	return (
		<article className="db-team" aria-label={team.root.name}>
			{(all ? team.lines : compact).map((line) => (
				<ConversationLine
					key={line.row.id}
					line={line}
					tops={tops}
					{...actions}
				/>
			))}
			{more > 0 && (
				<button
					type="button"
					className="db-more"
					onClick={() => setAll(!all)}
					aria-expanded={all}
				>
					{all ? "Show fewer" : `${more} more`}
				</button>
			)}
		</article>
	);
}
