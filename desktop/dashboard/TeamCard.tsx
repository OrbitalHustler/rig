import { useState } from "react";
import { peer, type ReaderProps } from "../conversation/contract";
import { clock, full } from "../date";
import { Marks } from "../marks";
import { RowAction } from "../RowAction";
import { Reference } from "../reference";
import { Badge } from "./Badge";
import type {
	Click,
	Conversation,
	DashboardProps,
	NodeRef,
	Target,
} from "./contract";
import {
	attention,
	type Line,
	personal,
	reasonText,
	type Team,
	waitingText,
} from "./groups";
import "./team.css";

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
type Identity = Pick<Conversation, "id" | "name">;
function number({ id, name }: Identity) {
	return name.endsWith(` #${id}`) ? "" : `#${id}`;
}
export function label(row: Identity) {
	return [row.name, number(row)].filter(Boolean).join(" ");
}
export function RigNumber(row: Identity) {
	const text = number(row);
	return text && <span className="db-number">{text}</span>;
}
export const nameTarget = ".db-name > :first-child";
// When a connection drops the action disappears, but its row stays.
function retainRow(button: HTMLButtonElement | null) {
	if (!button) return;
	return () => {
		if (button === document.activeElement)
			button
				.closest(".db-row")
				?.querySelector<HTMLElement>(nameTarget)
				?.focus();
	};
}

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

export function quiet(row: Conversation, now: number) {
	if (row.watch !== "current" || row.reason !== "Working" || row.since === null)
		return null;
	const minutes = Math.floor((now - row.since) / 60);
	return minutes >= 30 ? `No activity for ${minutes} min` : null;
}

export function age(now: number, since: number) {
	const min = Math.max(0, Math.floor((now - since) / 60));
	if (min < 1) return "now";
	if (min < 60) return `${min} min`;
	if (min < 1440)
		return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
	const days = Math.floor(min / 1440);
	return `${days} day${days === 1 ? "" : "s"}`;
}
export { clock, full };
export function Open({
	target,
	open,
	children,
	tip,
}: {
	target: Target;
	open: DashboardProps["open"];
	children?: React.ReactNode;
	tip?: string;
}) {
	const title = `Open ${target.kind === "conversation" ? label(target) : target.name}`;
	return (
		<a
			href={`#${target.kind}/${encodeURIComponent(target.id)}`}
			data-tip={tip ?? title}
			aria-label={title}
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
			{children ?? <Reference target={target} />}
		</a>
	);
}
export function WaitingFor({
	row,
	links,
	open,
}: Pick<ReaderProps, "links" | "open"> & { row: Conversation }) {
	if (!row.watches.length) return null;
	return (
		<div className="wait-links">
			Waiting for{" "}
			{row.watches.map((id) => {
				const target = peer(links, id);
				if (!target) return <span key={id}>#{id}</span>;
				return (
					<Open key={id} target={target} open={open}>
						<Reference target={target} state={target} />
					</Open>
				);
			})}
		</div>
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
						<Reference target={{ kind: "node", ...last }}>
							{(short.length > 3 ? [short[0], "…", last.name] : short).join(
								" / ",
							)}
						</Reference>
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

export function TeamGuides({ ancestors }: { ancestors: string[] }) {
	if (!ancestors.length) return null;
	return (
		<span aria-hidden="true" className="team-guides">
			{ancestors.slice(0, 5).map((id) => (
				<i key={id} />
			))}
		</span>
	);
}

type Actions = Pick<
	DashboardProps,
	"now" | "open" | "pausedGoal" | "requests"
> & {
	links: ReaderProps["links"];
	act?: (click: Click) => void;
};

export { reasonText } from "./groups";

function ConversationLine({
	line,
	links,
	tops,
	now,
	act,
	open,
	pausedGoal,
	requests,
	context,
}: { line: Line; tops: NodeRef[]; context?: string } & Actions) {
	const { row, depth } = line;
	const { id, name, reason, watch, since, action, turn, history } = row;
	const cards = requests?.(id);
	const silence = act && quiet(row, now);
	const words = !context && !personal(row) && row.line && excerpt(row.line);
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
			<TeamGuides ancestors={line.ancestors} />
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
								tip={[`Open ${label(row)}`, reasonText(row), exact]
									.filter(Boolean)
									.join("\n")}
							>
								{name}
							</Open>
						)}
						{row.agent !== "rig" && <RigNumber id={id} name={name} />}
						<Marks target={{ kind: "conversation", id, name }} where="card" />
						{since !== null && !silence && (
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
					{context && <span className="db-context">{context}</span>}
					{reason !== "Working" && !personal(row) && !context && (
						<span className="db-reason">{reasonText(row)}</span>
					)}
					{row.activity === "Asleep" && row.watches.length > 0 && (
						<WaitingFor row={row} links={links} open={open} />
					)}
					{mail.length > 0 && (
						<span className="db-reason">
							{mail
								.map((reason) =>
									reason === "Messages waiting"
										? waitingText(row.waiting)
										: reason,
								)
								.join(" · ")}
						</span>
					)}
					{row.goal &&
						row.goal !== "Active" &&
						row.goal !== "Complete" &&
						row.goal !== reason && (
							<span className="db-goal">Goal {row.goal.toLowerCase()}</span>
						)}
					{silence && <span className="quiet-time">{silence}</span>}
					{stale && <span className="db-stale">{stale}</span>}
				</div>
				{pausedGoal?.(id)}
				{words && (
					<div className="db-words" data-kind={row.line?.kind} data-tip={words}>
						{words}
					</div>
				)}
			</div>
			{cards}
			{act && action && turn && history && (
				<RowAction
					// A press on the old result must not activate its replacement.
					key={JSON.stringify([turn, history, action])}
					className="db-action"
					ref={retainRow}
					aria-label={`${action} ${label(row)}`}
					onClick={() => act({ id, turn, action, history })}
				>
					{action}
				</RowAction>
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
	const context = workerAttention(team.root, team.lines);
	return (
		<article className="db-team" aria-label={team.root.name}>
			{(all ? team.lines : compact).map((line) => (
				<ConversationLine
					key={line.row.id}
					line={line}
					context={line.depth === 0 ? context : undefined}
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

export function workerAttention(root: Conversation, lines: Line[]) {
	const waiting = lines.filter((l) => l.depth && attention(l.row));
	return waiting.length && !attention(root)
		? waiting.length === 1
			? `${waiting[0].row.name} needs you`
			: `${waiting.length} workers need you`
		: undefined;
}
