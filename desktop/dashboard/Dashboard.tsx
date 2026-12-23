import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icon";
import { Badge } from "./Badge";
import type { DashboardProps } from "./contract";
import { attention, groups } from "./groups";
import { clock, Open, TeamCard } from "./TeamCard";
import { Tip } from "./Tip";
import "./dashboard.css";

const nameTarget = ".db-name > :first-child";
function jump(el: HTMLElement) {
	el.scrollIntoView({ block: "center" });
	el.querySelector<HTMLElement>(nameTarget)?.focus({ preventScroll: true });
	el.animate(
		[{ backgroundColor: "#97baff2e" }, { backgroundColor: "transparent" }],
		650,
	);
}

function Shortcuts({ sets }: { sets: ReturnType<typeof groups> }) {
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
	const count = items.reduce(
		(n, g) => n + g.shown.filter((l) => attention(l.row)).length,
		0,
	);
	return (
		<nav className="db-index" aria-label="For you" data-expanded={expanded}>
			<h2>
				For you <span>{count}</span>
			</h2>
			<button
				className="db-toggle"
				type="button"
				aria-expanded={expanded}
				onClick={() => setExpanded(!expanded)}
			>
				For you <span>{count}</span>
				<Icon name="chevron" />
			</button>
			<div className="db-shortcuts">
				{!count && <p>Nothing needs you</p>}
				{items.map(({ group, shown }) => (
					<div key={shown[0].row.id}>
						<h3>{group.nodes.map((n) => n.name).join(" and ") || "No node"}</h3>
						{shown.map(({ row, depth }) => (
							<button
								key={row.id}
								type="button"
								data-ancestor={!attention(row)}
								data-tip={`${row.name}\n${row.reason}`}
								style={{ paddingLeft: Math.min(depth, 5) * 15 }}
								onClick={() => {
									setExpanded(false);
									const target = document.getElementById(`db-${row.id}`);
									if (target) jump(target);
								}}
							>
								<Badge row={row} />
								<span>{row.name}</span>
								{attention(row) && <small>{row.reason}</small>}
							</button>
						))}
					</div>
				))}
			</div>
		</nav>
	);
}

export function Dashboard({ rows, now, act, open }: DashboardProps) {
	const sets = useMemo(() => groups(rows), [rows]);
	const pending = useRef<HTMLElement | null>(null);
	const list = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		const next = pending.current;
		if (!next) return;
		const focus = next.isConnected ? next : list.current;
		focus?.focus({ preventScroll: true });
		pending.current = null;
	});
	const lost = rows[0]?.watch;
	const common = rows.length && rows.every((r) => r.watch === lost);
	const change: DashboardProps["act"] = (id, turn, action) => {
		const current = document.getElementById(`db-${id}`);
		const neighbours = Array.from(
			list.current?.querySelectorAll<HTMLElement>(".db-row") ?? [],
		);
		const index = current ? neighbours.indexOf(current) : -1;
		pending.current =
			(
				neighbours[index + 1] ?? neighbours[index - 1]
			)?.querySelector<HTMLElement>(nameTarget) ?? list.current;
		act(id, turn, action);
	};
	return (
		<div className="db">
			{common && lost !== "current" ? (
				<div className="db-warning" role="status">
					{typeof lost === "number"
						? `Not watching since ${clock(lost)}`
						: "Catching up"}
				</div>
			) : null}
			{sets.length ? (
				<div className="db-layout">
					<Shortcuts sets={sets} />
					<main
						className="db-list"
						ref={list}
						tabIndex={-1}
						data-common={!!common}
					>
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
																onClick={(e) =>
																	e.currentTarget
																		.closest(".db-group")
																		?.scrollIntoView()
																}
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
													tops={nodes}
													now={now}
													open={open}
													act={change}
												/>
											))}
										</div>
									</div>
								))}
							</section>
						))}
					</main>
				</div>
			) : (
				<div className="db-empty">
					<Icon name="rig" />
					<h2>No conversations yet</h2>
					<p>Conversations you start or import in Rig will appear here.</p>
				</div>
			)}
			<Tip />
		</div>
	);
}
