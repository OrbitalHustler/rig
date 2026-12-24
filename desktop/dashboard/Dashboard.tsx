import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { peopleLinks } from "../conversation/contract";
import { Icon } from "../icon";
import { Badge } from "./Badge";
import type {
	Click,
	DashboardProps,
	NodeRef,
	PilotChange,
	Snapshot,
} from "./contract";
import { attention, groups } from "./groups";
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
	directory,
	sets,
	requests,
	count,
}: {
	directory: DashboardProps["directory"];
	sets: ReturnType<typeof groups>;
	requests: PilotChange[];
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
				{directory}
			</div>
			<div className="db-shortcuts">
				{requests.map(({ request, worker }) => (
					<button
						type="button"
						key={request}
						onClick={(e) => {
							setExpanded(false);
							const target = e.currentTarget
								.closest(".see-dashboard")
								?.querySelector<HTMLElement>(
									`[data-request="${CSS.escape(request)}"]`,
								);
							if (target) jump(target, ".pilot-link");
						}}
					>
						<Badge row={{ id: worker.id, agent: "codex" }} />
						<span>{worker.name}</span>
						<small>Change pilot</small>
					</button>
				))}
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
	const heading = terminal ? "In a terminal" : "Not checked";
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
					tip={terminal ? "Terminal only · status unknown" : undefined}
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
	directory,
	hasIssues,
	snapshot,
	people,
	checkLaunch,
	connected,
	now,
	act,
	open,
	pausedGoal,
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
	const sets = useMemo(() => groups(rows), [rows]);
	const contacts = people ?? rows;
	const links = useMemo(() => peopleLinks(contacts), [contacts]);
	const requests = snapshot?.pilotChanges ?? [];
	const needs = rows.filter(attention).length + requests.length;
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
					<button type="button" onClick={() => setWarning("")}>
						Dismiss
					</button>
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
			{!needs && !sets.length && directory}
			{sets.length || failed.length || terminal.length || needs ? (
				<div className="db-layout">
					{needs > 0 && (
						<Shortcuts
							directory={directory}
							sets={sets}
							requests={requests}
							count={needs}
						/>
					)}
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
									{!needs && section === sets[0].section && directory}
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
												<span>{teams.reduce((n, t) => n + t.count, 0)}</span>
											</h3>
										)}
										<div className="db-block">
											{teams.map((team) => (
												<TeamCard
													key={team.root.id}
													team={team}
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
