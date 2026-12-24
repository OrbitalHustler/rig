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
import "../tab-bar.css";
import type { Target } from "../dashboard/contract";
import { Actions, Marks } from "../marks";
import { Editor, Jump, Placement, toggle } from "./Panels";
import { useShortcuts } from "./shortcuts";
import { type Choice, choice } from "./spaces";
import "./frame.css";
import "./tools.css";

const picks: Record<string, string[]> = {
	All: [],
	Editor: ["9", "11"],
	"Live pages": ["8"],
	Kitchen: ["2"],
	Money: ["13"],
	Move: ["21"],
};
export function defaults(lot: boolean) {
	return Object.entries(picks)
		.filter(([id]) => lot || id !== "Move")
		.map(([id, roots]) =>
			choice(id, id === "All" ? "All of this computer" : id, roots),
		);
}

function Preview() {
	const [scene, set] = useState({ lot: false, n: 0 });
	return (
		<App
			key={scene.n}
			lot={scene.lot}
			reset={(lot) => set({ lot, n: scene.n + 1 })}
		/>
	);
}
function App({ lot, reset }: { lot: boolean; reset: (lot: boolean) => void }) {
	const world = useWorld(lot);
	const [choices, set] = useState(() => defaults(lot));
	const [slim, narrow] = useState<boolean>();
	const [small, measure] = useState(
		() => matchMedia("(max-width:1099px)").matches,
	);
	useEffect(() => {
		const media = matchMedia("(max-width:1099px)");
		const update = () => measure(media.matches);
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);
	const compact = slim ?? small;
	const [panel, show] = useState<
		"find" | "new" | { edit: Choice } | { attach: Target }
	>();
	const close = () => show(undefined);
	const find = () =>
			show((old) => (old === "find" ? undefined : (old ?? "find"))),
		start = () => show("new"),
		fold = () => narrow(!compact);
	const [layout, send] = useReducer(navigate, initial);
	const [width, resize] = useState<number>();
	const [rename, edit] = useState<string>();
	const { current } = layout;
	const list = spaces(world.rows, world.tree, choices);
	const scope = list.find((s) => s.id === current.space) ?? list[0];
	const active = choices.find((s) => s.id === scope.id) ?? choices[0];
	function patch(id: string, change: Partial<Choice>) {
		set((old) => old.map((c) => (c.id === id ? { ...c, ...change } : c)));
	}
	function go(space: string) {
		send({ type: "space", space });
	}
	function editor(id?: string) {
		show({
			edit: choices.find((c) => c.id === id) ?? choice(crypto.randomUUID(), ""),
		});
	}
	function save(c: Choice, target?: Target) {
		if (choices.some((x) => x.id === c.id)) patch(c.id, c);
		else set((old) => [...old, c]);
		if (target) send({ type: "open", target, space: c.id });
		else go(c.id);
		close();
	}
	const held = active.held;
	function marks(t: Target, where: "node" | "header" | "card") {
		if (where === "node") {
			if (active.id !== "All") return null;
			const existing = choices.find(
				(c) => c.roots.length === 1 && c.roots[0] === t.id && !c.chats.length,
			);
			return (
				<button
					type="button"
					className="make-space"
					onClick={() =>
						existing
							? go(existing.id)
							: save(choice(crypto.randomUUID(), t.name, [t.id]), t)
					}
				>
					{existing ? "Go to its space" : "New space"}
				</button>
			);
		}
		const pinned = active.pins.some((p) => key(p) === key(t)),
			holding = held && key(held) === key(t);
		const loose =
			where === "header" &&
			t.kind === "conversation" &&
			world.rows.some((r) => r.id === t.id && !r.nodes.length && !r.pilot);
		const names = loose
			? list
					.slice(1)
					.filter((s) => s.chats.includes(t.id))
					.map((s) => s.name)
			: [];
		const pin = (pinned ? "Unpin " : "Pin ") + t.name,
			hold = (holding ? "Release " : "Hold ") + t.name;
		return (
			<span className="frame-marks" data-loose={loose || undefined}>
				<button
					type="button"
					title={pin}
					aria-label={pin}
					aria-pressed={pinned}
					onClick={() =>
						patch(active.id, {
							pins: pinned
								? active.pins.filter((p) => key(p) !== key(t))
								: [...active.pins, t],
						})
					}
				>
					<Icon name="pin" />
				</button>
				<button
					type="button"
					title={hold}
					aria-label={hold}
					aria-pressed={!!holding}
					onClick={() => patch(active.id, { held: holding ? undefined : t })}
				>
					<Icon name="hold" />
				</button>
				{loose && (
					<button type="button" onClick={() => show({ attach: t })}>
						No node · In {names.join(", ") || list[0].name}
					</button>
				)}
			</span>
		);
	}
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
	useShortcuts(layout, list, send, find, fold, start);
	useEffect(() => {
		if (!layout.closed) return;
		const timer = setTimeout(() => send({ type: "expire" }), 8000);
		return () => clearTimeout(timer);
	}, [layout.closed]);
	function view(p: Layout["current"]) {
		const space = list.find((s) => s.id === p.space) ?? list[0];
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
			data-slim={compact}
			style={{
				gridTemplateColumns:
					!compact && width ? `min(${width}px, 34vw) minmax(0,1fr)` : undefined,
			}}
		>
			<div className="frame-brand">
				<img src={logo} alt="Rig" />
				<b>{scope.name}</b>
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
				<button
					type="button"
					aria-label="Go to anything"
					title="Go to anything · Ctrl+K"
					onClick={find}
				>
					<Icon name="plus" />
				</button>
				{layout.closed && (
					<button
						type="button"
						className="undo-tab"
						title={`Reopen ${layout.closed.tab.name || layout.closed.tab.middle.name}`}
						onClick={() => send({ type: "undo" })}
					>
						Undo
					</button>
				)}
				<button
					type="button"
					title="New conversation · Alt+N"
					aria-label="New conversation"
					onClick={start}
				>
					New
				</button>
				<details className="try">
					<summary>Try</summary>
					<div>
						<small>Start fresh</small>
						<button type="button" onClick={() => reset(true)}>
							a lot
						</button>
						<button type="button" onClick={() => reset(false)}>
							reset
						</button>
					</div>
				</details>
			</nav>
			<Sidebar
				spaces={list}
				current={current}
				send={send}
				resize={resize}
				edit={editor}
				controls={
					<div className="rail-find">
						<button type="button" aria-label="Go to anything" onClick={find}>
							<Icon name="search" />
							<span>Go to anything</span>
							<small>Ctrl+K</small>
						</button>
						<button
							type="button"
							aria-label={compact ? "Show the names" : "Make this narrow"}
							title="Ctrl+B"
							onClick={fold}
						>
							<Icon name="hold" />
						</button>
					</div>
				}
			/>
			<Actions.Provider value={marks}>
				<div className="frame-host">
					{active.pins.length > 0 && (
						<nav className="pins" aria-label="Pinned">
							{active.pins.map((t) => (
								<div key={key(t)}>
									<button
										type="button"
										onClick={(e) =>
											open(t, e.ctrlKey || e.metaKey ? "background" : "middle")
										}
										onAuxClick={(e) => {
											if (e.button === 1) open(t, "background");
										}}
									>
										{t.name}
									</button>
									<Marks target={t} where="card" />
								</div>
							))}
						</nav>
					)}
					<div className="stage">
						{held && (!current.middle || key(held) !== key(current.middle)) && (
							<div key={active.id + key(held)} className="held">
								{world.render(held, (t, m) => open(t, m ?? "middle"), true)}
							</div>
						)}
						<div className="frame-panes">
							{Array.from(views(layout), ([id, p]) => (
								<div className="frame-view" key={id} hidden={p !== current}>
									{view(p)}
								</div>
							))}
						</div>
					</div>
				</div>
			</Actions.Provider>
			{panel === "find" && (
				<Jump
					list={list}
					current={scope.id}
					open={open}
					go={go}
					close={close}
				/>
			)}
			{typeof panel === "object" && "edit" in panel && (
				<Editor
					draft={panel.edit}
					all={list[0]}
					save={save}
					close={close}
					remove={
						choices.some((c) => c.id === panel.edit.id)
							? () => {
									set(choices.filter((c) => c.id !== panel.edit.id));
									send({ type: "drop", space: panel.edit.id });
									close();
								}
							: undefined
					}
				/>
			)}
			{(panel === "new" ||
				(typeof panel === "object" && "attach" in panel)) && (
				<Placement
					draft={world.draft(`start/${active.id}`)}
					list={list}
					space={scope}
					target={panel === "new" ? undefined : panel.attach}
					launch={world.launch}
					finish={(target, node) => {
						if (!node && active.id !== "All")
							patch(active.id, { chats: [...active.chats, target.id] });
						if (current.middle) send({ type: "right", right: { target } });
						else open(target);
						close();
					}}
					change={(space, id) =>
						set((old) =>
							old.map((c) =>
								c.id === space ? { ...c, chats: toggle(c.chats, id) } : c,
							),
						)
					}
					attach={(id, node) => {
						world.attach(id, node);
						set((old) =>
							old.map((c) => ({
								...c,
								chats: c.chats.filter((x) => x !== id),
							})),
						);
						close();
					}}
					close={close}
				/>
			)}
		</div>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Preview />);
