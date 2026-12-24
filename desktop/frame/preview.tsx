import { useEffect, useReducer, useState } from "react";
import { createRoot } from "react-dom/client";
import "../style.css";
import { Beside } from "../beside/Beside";
import { key } from "../beside/related";
import { Badge } from "../dashboard/Badge";
import type { Navigate } from "../dashboard/contract";
import { Dashboard } from "../dashboard/Dashboard";
import { attention, branches } from "../dashboard/groups";
import { Icon } from "../icon";
import { Nodes } from "../nodes/Nodes";
import { revealTab } from "../reveal";
import logo from "../rig.png";
import { initial, type Layout, navigate, views } from "./navigation";
import { Sidebar } from "./Sidebar";
import { spaces } from "./spaces";
import { path, useWorld } from "./world";
import "./frame.css";

function App() {
	const world = useWorld();
	const [layout, send] = useReducer(navigate, initial);
	const [width, resize] = useState<number>();
	const [rename, edit] = useState<string>();
	const { current } = layout;
	const list = spaces(world.rows);
	const { roots, visit } = branches(world.rows);
	const urgent = new Set<string>();
	for (const { row, ancestors } of roots.flatMap((root) => visit(root, []))) {
		if (!attention(row)) continue;
		for (const id of [row.id, ...ancestors]) urgent.add(`conversation/${id}`);
	}
	for (const person of list[0].snapshot.people.filter(attention))
		for (const id of person.nodes) urgent.add(`node/${id}`);
	const open: Navigate = (target, mode) => send({ type: "open", target, mode });
	const desk = (id: "Nodes" | "Conversations") =>
		send({ type: "dashboard", id });
	useEffect(() => {
		function history(e: KeyboardEvent) {
			if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
				e.preventDefault();
				send({ type: e.key === "ArrowLeft" ? "back" : "forward" });
			}
		}
		window.addEventListener("keydown", history);
		return () => window.removeEventListener("keydown", history);
	}, []);
	function view(p: Layout["current"]) {
		const space = list.find((s) => s.name === p.space) ?? list[0];
		if (!p.middle) {
			if (p.id === "Nodes")
				return (
					<Nodes
						snapshot={space.snapshot}
						open={(target, mode) => {
							open(target, mode === "background" ? "background" : undefined);
							if (mode === "compose")
								requestAnimationFrame(() =>
									document
										.querySelector<HTMLTextAreaElement>(
											".frame-view:not([hidden]) .side-middle .node-start textarea",
										)
										?.focus(),
								);
						}}
					/>
				);
			const { rows } = space;
			return (
				<Dashboard
					connected
					now={world.now}
					snapshot={{
						rows,
						checked: rows.length,
						total: rows.length,
						terminal: [],
						failed: [],
					}}
					open={(target, mode) =>
						open(target, mode === "background" ? mode : undefined)
					}
					act={world.act}
				/>
			);
		}
		const target = p.middle;
		const middle =
			target.kind === "node"
				? {
						node: target,
						path: path(target.id).slice(0, -1),
						ended: target.id === "9" ? ["20"] : [],
						index: () => desk("Nodes"),
					}
				: world.rows.find((r) => r.id === target.id);
		if (!middle) return null;
		return (
			<Beside
				middle={middle}
				rows={world.rows}
				navigate={(target, mode, replace) =>
					send({ type: "open", target, mode, replace })
				}
				now={world.now}
				render={world.render}
				writing={world.writing}
				right={{
					selection: p.right,
					select: (right) => send({ type: "right", right }),
				}}
			/>
		);
	}
	return (
		<div
			className="frame"
			style={{
				gridTemplateColumns: width
					? `min(${width}px, 34vw) minmax(0,1fr)`
					: undefined,
			}}
		>
			<div className="frame-brand">
				<img src={logo} alt="Rig" />
				<b>
					{current.space === "All" ? "All of this computer" : current.space}
				</b>
			</div>
			<nav className="frame-top" aria-label="Navigation">
				{(["back", "forward"] as const).map((dir) => (
					<button
						type="button"
						key={dir}
						aria-label={dir === "back" ? "Back" : "Forward"}
						disabled={!layout[dir].length}
						onClick={() => send({ type: dir })}
					>
						<Icon name={dir} />
					</button>
				))}
				{(["Conversations", "Nodes"] as const).map((id) => (
					<button
						type="button"
						key={id}
						aria-current={current.id === id}
						onClick={() => desk(id)}
					>
						{id}
					</button>
				))}
				<div className="frame-tabs">
					{layout.tabs
						.filter((t) => t.space === current.space)
						.map((tab) => {
							const selected = current.id === tab.id;
							const title = tab.name || tab.middle.name;
							const row =
								tab.middle.kind === "conversation" &&
								world.rows.find((r) => r.id === tab.middle.id);
							return (
								<div
									className="frame-tab"
									key={tab.id}
									ref={selected ? revealTab : null}
									data-active={selected}
								>
									{rename === tab.id ? (
										<input
											aria-label="Tab name"
											defaultValue={title}
											ref={(el) => el?.select()}
											onKeyDown={(e) => {
												if (e.key === "Escape") edit(undefined);
												if (e.key === "Enter") e.currentTarget.blur();
											}}
											onBlur={(e) => {
												send({
													type: "rename",
													name: e.target.value,
													id: tab.id,
												});
												edit(undefined);
											}}
										/>
									) : (
										<button
											type="button"
											aria-current={selected}
											title={title}
											aria-label={title}
											onClick={() => send({ type: "select", id: tab.id })}
											onDoubleClick={() => edit(tab.id)}
											onAuxClick={(e) => {
												if (e.button === 1) send({ type: "close", id: tab.id });
											}}
										>
											{row ? <Badge row={row} /> : <Icon name="page" />}
											<span>{title}</span>
											{(urgent.has(key(tab.middle)) ||
												(tab.right && urgent.has(key(tab.right.target)))) && (
												<i title="Needs you" />
											)}
										</button>
									)}
									<button
										type="button"
										aria-label={`Close ${title}`}
										onClick={() => send({ type: "close", id: tab.id })}
									>
										<Icon name="close" />
									</button>
								</div>
							);
						})}
				</div>
			</nav>
			<Sidebar spaces={list} current={current} send={send} resize={resize} />
			<div className="frame-host">
				{Array.from(views(layout), ([id, p]) => (
					<div className="frame-view" key={id} hidden={p !== current}>
						{view(p)}
					</div>
				))}
			</div>
		</div>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
