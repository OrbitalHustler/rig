import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { peopleLinks } from "../conversation/contract";
import { Icon } from "../icon";
import { RowAction } from "../RowAction";
import { Badge } from "./Badge";
import type {
	Click,
	Conversation,
	Cut,
	DashboardProps,
	NodeRef,
	Snapshot,
} from "./contract";
import { attention, attentionCount, groups } from "./groups";
import {
	clock,
	label,
	nameTarget,
	Open,
	RigNumber,
	reasonText,
	TeamCard,
} from "./TeamCard";
import { Tip } from "./Tip";
import "./dashboard.css";

function jump(el: HTMLElement, selector = nameTarget) {
	el.scrollIntoView({ block: "center" });
	el.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
	el.animate(
		[{ backgroundColor: "#97baff2e" }, { backgroundColor: "transparent" }],
		650,
	);
}

function Shortcuts({
	sets,
	count,
}: {
	sets: ReturnType<typeof groups>;
	count: number;
}) {
	const [expanded, setExpanded] = useState(false);
	const items = sets
		.flatMap((s) => s.groups)
		.map((group) => {
			const lines = group.teams.flatMap((t) => t.lines);
			const ancestors = new Set(
				lines.filter((l) => attention(l.row)).flatMap((l) => l.ancestors),
			);
			const shown = lines.filter(
				(l) => attention(l.row) || ancestors.has(l.row.id),
			);
			return { group, shown };
		})
		.filter((g) => g.shown.length);
	return (
		<nav className="db-index" aria-label="For you" data-expanded={expanded}>
			<h2>
				For you <span>{count}</span>
			</h2>
			<div className="db-toggle-line">
				<button
					className="db-toggle"
					type="button"
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
				>
					For you <span>{count}</span>
					<Icon name="chevron" />
				</button>
			</div>
			<div className="db-shortcuts">
				{items.map(({ group, shown }) => (
					<div key={shown[0].row.id}>
						<h3>{group.nodes.map((n) => n.name).join(" and ") || "No node"}</h3>
						{shown.map(({ row, depth }) => (
							<button
								key={row.id}
								type="button"
								data-ancestor={!attention(row)}
								data-tip={`${label(row)}\n${reasonText(row)}`}
								style={{ paddingLeft: Math.min(depth, 5) * 15 }}
								onClick={(e) => {
									setExpanded(false);
									const target = e.currentTarget
										.closest(".db")
										?.querySelector<HTMLElement>(
											`[data-id="${CSS.escape(row.id)}"]`,
										);
									if (target) jump(target);
								}}
							>
								<Badge row={row} />
								<span>{row.name}</span>
								{row.agent !== "rig" && (
									<RigNumber id={row.id} name={row.name} />
								)}
								{attention(row) && <small>{reasonText(row)}</small>}
							</button>
						))}
					</div>
				))}
			</div>
		</nav>
	);
}

function Names({
	items,
	open,
	terminal = false,
}: {
	items: Snapshot["failed"];
	open: DashboardProps["open"];
	terminal?: boolean;
}) {
	const heading = terminal ? "Saved Claude chats" : "Not checked";
	return (
		<section aria-label={heading} className="db-names">
			<h2>
				{heading}
				<span>{items.length}</span>
			</h2>
			{items.map(({ id, name }) => (
				<Open
					key={id}
					target={{ id, name, kind: "conversation" }}
					open={open}
					tip={terminal ? "Read saved history in Rig" : undefined}
				>
					<Badge row={{ id, agent: terminal ? "claude" : "codex" }} />
					<span>{name}</span>
					<RigNumber id={id} name={name} />
					<Icon name="forward" />
				</Open>
			))}
		</section>
	);
}

export function Dashboard({
	hasIssues,
	snapshot,
	people,
	space,
	resume,
	checkLaunch,
	connected,
	now,
	act,
	open,
	pausedGoal,
	requests,
}: DashboardProps) {
	const { rows, checked, total, failed, terminal } = snapshot ?? {
		rows: [],
		checked: 0,
		total: 0,
		failed: [],
		terminal: [],
	};
	const complete = connected && !!snapshot && checked === total;
	const visible = new Set(rows.map((r) => r.id));
	const missing = failed.filter((r) => !visible.has(r.id));
	const project = useRef<NodeRef | undefined>(undefined);
	const [warning, setWarning] = useState("");
	const sets = useMemo(() => groups(rows, snapshot), [rows, snapshot]);
	const [progress, setProgress] = useState("");
	const [failures, setFailures] = useState<string[]>([]);
	const canResume = (r: Conversation): r is Cut =>
		connected &&
		!!resume &&
		r.reason === "Cut off" &&
		r.watch === "current" &&
		r.action === "Done" &&
		!!r.history &&
		!!r.turn;
	async function run(targets: Cut[]) {
		if (!resume || progress) return;
		setFailures([]);
		const failed: string[] = [];
		for (const [i, row] of targets.entries()) {
			setProgress(`Resuming ${i + 1} of ${targets.length}…`);
			const error = await resume(row).catch(
				() => "Reply lost. Check the conversation.",
			);
			if (error) failed.push(`${label(row)} · ${error}`);
		}
		setFailures(failed);
		setProgress("");
	}
	function button(candidates: Conversation[], scope: "all" | "group" | "row") {
		const targets = candidates.filter(canResume);
		if (!targets.length) return null;
		const single = scope === "row";
		return (
			<RowAction
				className="db-resume"
				key={JSON.stringify(targets.map((r) => [r.id, r.turn, r.history]))}
				disabled={!!progress}
				aria-label={single ? `Resume ${label(targets[0])}` : undefined}
				onClick={() => void run(targets)}
			>
				{single
					? "Resume"
					: scope === "all"
						? "Resume all"
						: `Resume (${targets.length})`}
			</RowAction>
		);
	}
	const cuts = rows.filter(canResume);
	const contacts = people ?? rows;
	const links = useMemo(() => peopleLinks(contacts), [contacts]);
	const needs = attentionCount(
		rows,
		snapshot?.messages?.length,
		snapshot?.pilotChanges?.length,
	);
	const pending = useRef<HTMLElement | null>(null);
	const list = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const next = pending.current;
		if (!next || document.activeElement !== document.body) return;
		const focus = next.isConnected ? next : list.current;
		focus?.focus({ preventScroll: true });
		pending.current = null;
	});
	const lost = rows[0]?.watch;
	const common =
		rows.length === total &&
		rows.length > 0 &&
		rows.every((r) => r.watch === lost);
	const change = async (click: Click) => {
		const { id, action } = click;
		const current = list.current?.querySelector<HTMLElement>(
			`[data-id="${CSS.escape(id)}"]`,
		);
		const neighbours = Array.from(
			list.current?.querySelectorAll<HTMLElement>(".db-row") ?? [],
		);
		const index = current ? neighbours.indexOf(current) : -1;
		pending.current =
			(
				neighbours[index + 1] ?? neighbours[index - 1]
			)?.querySelector<HTMLElement>(nameTarget) ?? list.current;
		setWarning("");
		const row = rows.find((r) => r.id === id);
		const name = row ? label(row) : `#${id}`;
		const result = await act(click).catch(() => "unknown");
		if (result !== "applied") {
			pending.current = null;
			setWarning(
				result === "stale"
					? `${name} changed. ${action} was not applied.`
					: result === "failed"
						? `Could not save ${action} for ${name}.`
						: `Could not confirm ${action} for ${name}. Check the refreshed list.`,
			);
		}
	};
	return (
		<div
			className="db"
			onClickCapture={(e) => {
				const node = project.current;
				project.current = undefined;
				if (node && e.detail === 2 && !e.ctrlKey && !e.metaKey) {
					e.stopPropagation();
					e.preventDefault();
					open({ ...node, kind: "node" });
				}
			}}
		>
			{progress ? (
				<div className="db-recovery" role="status">
					{progress}
				</div>
			) : (
				cuts.length > 0 && (
					<div className="db-recovery">
						<span>
							{cuts.length}{" "}
							{cuts.length === 1 ? "conversation" : "conversations"} cut off{" "}
							{space ? `in ${space}` : "across all spaces"}
						</span>
						{button(cuts, "all")}
					</div>
				)
			)}
			{failures.length > 0 && (
				<div className="db-warning db-failures" role="alert">
					Could not confirm resume{" "}
					<RowAction onClick={() => setFailures([])}>Dismiss</RowAction>
					{failures.map((message) => (
						<div key={message}>{message}</div>
					))}
				</div>
			)}
			{checkLaunch && (
				<div className="db-warning" role="status">
					Launch unconfirmed.
					<button type="button" onClick={checkLaunch}>
						Check in All conversations
					</button>
				</div>
			)}
			{warning && (
				<div className="db-warning" role="alert">
					{warning}{" "}
					<RowAction onClick={() => setWarning("")}>Dismiss</RowAction>
				</div>
			)}
			{!connected ? (
				<div className="db-warning" role="status">
					Reconnecting · updates paused
				</div>
			) : common && typeof lost === "number" ? (
				<div className="db-warning" role="status">
					Not watching since {clock(lost)}
				</div>
			) : !complete && snapshot ? (
				<div className="db-checking" role="status">
					{checked + failed.length < total ? "Checking" : "Checked"} {checked}{" "}
					of {total}
					{failed.length > 0 && ` · ${failed.length} not checked`}
				</div>
			) : null}
			{sets.length || failed.length || terminal.length || needs ? (
				<div className="db-layout">
					{needs > 0 && <Shortcuts sets={sets} count={needs} />}
					<div
						className="db-list"
						ref={list}
						tabIndex={-1}
						data-common={connected && common && typeof lost === "number"}
					>
						{missing.length > 0 && <Names items={missing} open={open} />}
						{sets.map(({ section, groups: blocks, count }) => (
							<section key={section} aria-label={section}>
								<h2>
									<button
										type="button"
										onClick={(e) =>
											e.currentTarget.closest("section")?.scrollIntoView()
										}
									>
										{section}
										<span>{count}</span>
									</button>
								</h2>
								{blocks.map(({ nodes, teams }) => (
									<div
										className="db-group"
										data-flat={section === "Done recently"}
										key={JSON.stringify(nodes.map((n) => n.id))}
									>
										{section !== "Done recently" && (
											<h3>
												{nodes.length ? (
													nodes.map((node) => (
														<div key={node.id} className="db-project">
															<button
																type="button"
																className="db-top"
																onAuxClick={(e) => {
																	if (e.button === 1)
																		open(
																			{ ...node, kind: "node" },
																			"background",
																		);
																}}
																onClick={(e) => {
																	if (e.ctrlKey || e.metaKey)
																		return open(
																			{ ...node, kind: "node" },
																			"background",
																		);
																	project.current = node;
																	e.currentTarget
																		.closest(".db-group")
																		?.scrollIntoView();
																}}
																data-tip={node.name}
															>
																{node.name}
															</button>
															<Open
																target={{ ...node, kind: "node" }}
																open={open}
															>
																<Icon name="forward" />
															</Open>
														</div>
													))
												) : (
													<button
														type="button"
														className="db-top"
														onClick={(e) =>
															e.currentTarget
																.closest(".db-group")
																?.scrollIntoView()
														}
													>
														No node
													</button>
												)}
												{button(
													teams.flatMap((t) => t.lines.map((l) => l.row)),
													"group",
												)}
												<span>{teams.reduce((n, t) => n + t.count, 0)}</span>
											</h3>
										)}
										<div className="db-block">
											{teams.map((team) => (
												<TeamCard
													key={team.root.id}
													team={team}
													resumeButton={(row) => button([row], "row")}
													requests={requests}
													links={links}
													tops={nodes}
													now={now}
													open={open}
													act={connected ? change : undefined}
													pausedGoal={connected ? pausedGoal : undefined}
												/>
											))}
										</div>
									</div>
								))}
							</section>
						))}
						{terminal.length > 0 && (
							<Names items={terminal} open={open} terminal />
						)}
					</div>
				</div>
			) : hasIssues || (checkLaunch && complete) ? null : (
				<div className="db-empty">
					<Icon name="rig" />
					{!complete ? (
						<h2>
							{connected ? "Checking conversations…" : "Waiting for Core…"}
						</h2>
					) : total ? (
						<>
							<h2>Nothing needs you</h2>
							<p>Find earlier conversations in All.</p>
						</>
					) : (
						<>
							<h2>No conversations yet</h2>
							<p>Conversations you start or import in Rig will appear here.</p>
						</>
					)}
				</div>
			)}
			<Tip />
		</div>
	);
}
