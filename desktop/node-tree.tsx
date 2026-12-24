import {
	type DragEvent,
	type KeyboardEvent,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { choice } from "./frame/spaces";
import { Icon } from "./icon";
import { Marks } from "./marks";
import { revealOnResize } from "./reveal";

import {
	type Branches,
	type Deletion,
	indexTree,
	nameOf,
	type Placement,
} from "./tree";
import type { Page, Workspace } from "./workspace";

const moves = [
	["up", "Move up", "ArrowUp", "↑"],
	["down", "Move down", "ArrowDown", "↓"],
	["indent", "Indent", "ArrowRight", "→"],
	["outdent", "Outdent", "ArrowLeft", "←"],
] as const;
type Menu = { id: number; x: number; y: number };
type Indicator = { id: number | null; placement: Placement };

function TreeDialog({
	onKeyDown,
	menu,
	close,
	children,
}: {
	onKeyDown?: (e: KeyboardEvent<HTMLDialogElement>) => void;
	menu?: Menu;
	close: () => void;
	children: React.ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		dialog.showModal();

		if (menu) {
			dialog.style.left = `clamp(6px, ${menu.x}px, 100vw - ${dialog.offsetWidth + 6}px)`;
			dialog.style.top = `clamp(6px, ${menu.y}px, 100vh - ${dialog.offsetHeight + 6}px)`;
		}
		return () => dialog.close();
	}, [menu]);
	return createPortal(
		<dialog
			ref={ref}
			onKeyDown={onKeyDown}
			className={menu ? undefined : "confirm-delete"}
			aria-label={menu ? "Node actions" : "Confirm deletion"}
			onCancel={close}
			onPointerDown={(e) => {
				if (menu && e.target === e.currentTarget) close();
			}}
		>
			{children}
		</dialog>,
		document.body,
	);
}

const trackFocusedRow = revealOnResize(".row:focus-within");

export function revealPage(row: HTMLElement | null) {
	row?.scrollIntoView({ block: "nearest" });
}

export type ShowMenu = (id: number, x: number, y: number) => void;
export function NodeTree({
	menuRef,
	workspace,
	alerts,
}: {
	workspace: Workspace;
	alerts: Set<number>;
	menuRef: React.RefObject<ShowMenu | null>;
}) {
	const { pages, active, collapsed, failure, busy } = workspace;
	const tree = indexTree(pages, collapsed);
	const { ids: members } = workspace.scope;
	if (active && !members.has(String(active.id))) {
		const root = [...tree.ancestors(active.id)].at(-1) ?? active.id;
		members.add(String(root));
		for (const id of tree.walk(root, true)) members.add(String(id));
	}
	const display = workspace.all
		? tree
		: indexTree(
				pages
					.filter((p) => members.has(String(p.id)))
					.map((p) =>
						p.parent && !members.has(String(p.parent))
							? { ...p, parent: null }
							: p,
					),
				collapsed,
			);
	const [dialog, setDialog] = useState<
		Menu | { action: Deletion; names: string[]; treeVersion: number }
	>();
	const menu = dialog && "x" in dialog ? dialog : undefined;
	const confirmation = dialog && "action" in dialog ? dialog : undefined;
	const dragVersion = useRef(0);
	const source = useRef<number | Branches | null>(null);
	const visible = [...display.visible()];
	const [selection, setSelection] = useState<{
		ids?: Set<number>;
		anchor?: number;
	}>({});
	const { ids, anchor } = selection;
	const shown = new Set(visible);
	if (
		(anchor !== undefined && !shown.has(anchor)) ||
		(ids?.size && [...ids].some((id) => !shown.has(id)))
	) {
		const remaining = new Set(visible.filter((id) => ids?.has(id)));
		setSelection({
			anchor: anchor !== undefined && shown.has(anchor) ? anchor : undefined,
			ids: remaining?.size ? remaining : undefined,
		});
	}
	function click(id: number, ctrl: boolean, shift: boolean) {
		if (!workspace.canNavigate) return;
		if (shift) {
			const start = anchor ?? active?.id ?? id;
			const a = visible.indexOf(start);
			const b = visible.indexOf(id);
			setSelection({
				anchor: start,
				ids: new Set(visible.slice(Math.min(a, b), Math.max(a, b) + 1)),
			});
		} else if (ctrl) {
			const next = new Set(ids);
			if (!next.delete(id)) next.add(id);
			setSelection({ ids: next, anchor: id });
		} else {
			setSelection({ anchor: id });
			workspace.select(id);
		}
	}
	const [indicator, setIndicator] = useState<Indicator>();
	const dismiss = () => setDialog(undefined);
	const enabled = workspace.canManage;
	const menuPage = menu && tree.byId.get(menu.id);
	useLayoutEffect(() => {
		if (!enabled) {
			setDialog(undefined);
			source.current = null;
			setIndicator(undefined);
		}
	}, [enabled]);
	function openMenu(id: number, x: number, y: number) {
		if (!workspace.canManage || !tree.byId.has(id)) return;
		if (!ids?.has(id)) setSelection({ anchor: id });
		document.getElementById(`page-${id}`)?.focus();
		setDialog({ id, x, y });
	}
	useImperativeHandle(menuRef, () => (id, x, y) => {
		if (!workspace.canManage || !tree.byId.has(id)) return;
		setSelection({ anchor: id });
		setDialog({ id, x, y });
	});
	function askDelete(page: Page) {
		if (!workspace.canManage || (ids?.size === 0 && anchor === page.id)) return;
		const branches = tree.branches(ids?.size ? ids : new Set([page.id]));
		const names = branches.roots.map((id) => nameOf(tree.byId.get(id) ?? page));
		setDialog({
			treeVersion: workspace.treeVersion,
			action: { kind: "delete", ...branches },
			names,
		});
	}
	function key(event: KeyboardEvent, page: Page) {
		if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
		if (event.shiftKey) {
			if (!menu && !event.altKey && event.key === "F10") {
				event.preventDefault();
				const rect = event.currentTarget.getBoundingClientRect();
				openMenu(page.id, rect.left, rect.bottom);
			}
			return;
		}
		const arrow = moves.find(([, , key]) => key === event.key);
		if (event.altKey && arrow) {
			event.preventDefault();
			const move = tree.step(page, arrow[0], shown);
			if (move) {
				dismiss();
				workspace.change(move);
			}
		} else if (!event.altKey && event.key === "Delete") {
			event.preventDefault();
			if (!event.repeat) askDelete(page);
		}
	}
	function endDrag() {
		source.current = null;
		setIndicator(undefined);
	}
	function destination(event: DragEvent<HTMLElement>) {
		if (!workspace.canManage || source.current === null) return;
		const row = (event.target as Element).closest<HTMLElement>(".row");
		// Only space below the last visible row is a root append target.
		if (!row) {
			const list = event.currentTarget
				.querySelector("ul")
				?.getBoundingClientRect();
			if (
				!list ||
				event.clientY < list.bottom ||
				event.clientX < list.left ||
				event.clientX >= list.right
			)
				return;
		}
		const target = row ? tree.byId.get(Number(row.dataset.id)) : null;
		if (target === undefined) return;
		let placement: Placement = "after";
		if (row) {
			const rect = row.getBoundingClientRect();
			const ratio = (event.clientY - rect.top) / rect.height;
			placement = ratio < 0.27 ? "before" : ratio > 0.73 ? "after" : "inside";
		}
		const move = tree.drop(source.current, target, placement);
		if (move) return { move, indicator: { id: target?.id ?? null, placement } };
	}
	function preview(e: DragEvent<HTMLElement>) {
		if (!workspace.canManage || source.current === null) return;
		e.preventDefault();
		const drop = destination(e);
		e.dataTransfer.dropEffect = drop ? "move" : "none";
		setIndicator(drop?.indicator);
	}
	function branch(parent: number | null, depth: number): React.ReactNode {
		return (
			<ul
				style={
					{ "--guide": `min(${depth * 12 - 2}px,30%)` } as React.CSSProperties
				}
			>
				{display.children.get(parent)?.map(({ id }) => {
					const page = tree.byId.get(id);
					if (!page) return null;
					const current = active?.id === page.id;
					const name = nameOf(page);
					const expandable = tree.children.has(page.id);
					const expanded = expandable && !collapsed.has(page.id);
					const toggle = expanded ? "Collapse" : "Expand";
					return (
						<li key={page.id}>
							<div
								className="row"
								data-id={page.id}
								data-drop={
									indicator?.id === page.id ? indicator.placement : undefined
								}
								style={{ paddingLeft: `min(${depth * 12}px, 32%)` }}
							>
								{expandable ? (
									<button
										type="button"
										className="fold"
										aria-expanded={expanded}
										aria-label={`${toggle} ${name}`}
										disabled={!!failure && !workspace.canNavigate}
										onClick={() => workspace.toggle(page.id)}
									>
										<Icon name="chevron" />
									</button>
								) : (
									<span className="fold" />
								)}
								<button
									type="button"
									className="page"
									id={`page-${page.id}`}
									onKeyDown={(e) => key(e, page)}
									draggable={enabled}
									onDragStart={(e) => {
										if (!ids?.has(page.id)) setSelection({ anchor: page.id });
										dragVersion.current = workspace.treeVersion;
										source.current =
											ids?.has(page.id) && ids.size > 1
												? tree.branches(ids)
												: page.id;
										e.dataTransfer.effectAllowed = "move";
										e.dataTransfer.setData(
											"application/x-rig-page",
											String(page.id),
										);
									}}
									onDragEnd={endDrag}
									ref={current ? revealPage : null}
									aria-pressed={ids?.has(page.id) ?? false}
									aria-current={current ? "page" : undefined}
									disabled={!!failure && !workspace.canNavigate}
									title={name}
									onAuxClick={(e) => {
										if (e.button === 1) workspace.select(page.id, true);
									}}
									onClick={(e) => click(page.id, e.ctrlKey, e.shiftKey)}
								>
									<Icon name="page" />
									<span>{name}</span>
									{alerts.has(page.id) && <i title="Needs you" />}
								</button>

								<button
									type="button"
									className="add"
									title="Add sibling"
									aria-label={`Add sibling to ${name}`}
									disabled={!workspace.canManage}
									onClick={() => workspace.create(page.parent)}
								>
									<Icon name="sibling" />
								</button>
								<button
									type="button"
									className="add"
									title="Add child"
									aria-label={`Add child to ${name}`}
									disabled={!workspace.canManage}
									onClick={() => workspace.create(page.id)}
								>
									<Icon name="child" />
								</button>
								<Marks target={{ kind: "node", id: String(id), name }} />
								<button
									type="button"
									className="node-more"
									aria-label={`More actions for ${name}`}
									disabled={!workspace.canManage}
									onClick={(e) => {
										const r = e.currentTarget.getBoundingClientRect();
										openMenu(id, r.left, r.bottom);
									}}
								>
									…
								</button>
							</div>
							{expanded && branch(page.id, depth + 1)}
						</li>
					);
				})}
			</ul>
		);
	}
	function commands(page: Page) {
		const held = workspace.current.choice.held;
		const holding = held?.kind === "node" && held.id === String(page.id);
		const existing = workspace.spaces.find(
			({ choice: c }) =>
				c.roots.length === 1 &&
				c.roots[0] === String(page.id) &&
				!c.chats.length,
		);
		function run(action: () => void) {
			dismiss();
			action();
		}
		return (
			<>
				<button
					type="button"
					onClick={() => run(() => workspace.create(page.parent))}
				>
					Add sibling
				</button>
				<button
					type="button"
					onClick={() => run(() => workspace.create(page.id))}
				>
					Add child
				</button>
				<button
					type="button"
					onClick={() =>
						run(() =>
							workspace.mark({
								held: holding
									? undefined
									: { kind: "node", id: String(page.id), name: nameOf(page) },
							}),
						)
					}
				>
					{holding ? "Release" : "Hold"}
				</button>
				<hr />
				{workspace.all && (
					<button
						type="button"
						onClick={() =>
							run(() =>
								existing
									? workspace.switchSpace(existing.choice.id)
									: workspace.editSpace(
											choice(crypto.randomUUID(), nameOf(page), [
												String(page.id),
											]),
											false,
											page.id,
										),
							)
						}
					>
						{existing ? "Go to its space" : "New space"}
					</button>
				)}
				{moves.map(([direction, label, , symbol]) => {
					const move = tree.step(page, direction, shown);
					return (
						<button
							key={direction}
							type="button"
							disabled={!move}
							onClick={() => move && run(() => workspace.change(move))}
						>
							{label}
							<kbd>Alt {symbol}</kbd>
						</button>
					);
				})}
				<hr />
				<button
					type="button"
					className="delete"
					onClick={() => askDelete(page)}
				>
					{ids && ids.size > 1
						? "Delete selection"
						: tree.children.has(page.id)
							? "Delete subtree"
							: "Delete node"}
					<kbd>Del</kbd>
				</button>
			</>
		);
	}
	return (
		<>
			<nav
				ref={trackFocusedRow}
				aria-label="Nodes"
				aria-busy={busy}
				onContextMenu={(e) => {
					e.preventDefault();
					const row = (e.target as Element).closest<HTMLElement>(".row");
					if (row) openMenu(Number(row.dataset.id), e.clientX, e.clientY);
				}}
				data-end={indicator?.id === null || undefined}
				onDragEnter={preview}
				onDragOver={preview}
				onDragLeave={(e) => {
					if (!e.currentTarget.contains(e.relatedTarget as Node | null))
						setIndicator(undefined);
				}}
				onDrop={(e) => {
					e.preventDefault();
					const drop = destination(e);
					endDrag();
					if (drop) workspace.change(drop.move, dragVersion.current);
				}}
			>
				{branch(null, 0)}
			</nav>
			{enabled && menu && menuPage && (
				<TreeDialog
					key="menu"
					menu={menu}
					close={dismiss}
					onKeyDown={(e) => key(e, menuPage)}
				>
					<div className="commands">{commands(menuPage)}</div>
				</TreeDialog>
			)}
			{enabled && confirmation && (
				<TreeDialog key="confirm" close={dismiss}>
					<h1>
						Delete {confirmation.action.expected.length}{" "}
						{confirmation.action.expected.length === 1 ? "node" : "nodes"}?
					</h1>
					<div className="delete-targets">
						{confirmation.action.roots.map((id, i) => (
							<div key={id} className="delete-target">
								<bdi title={confirmation.names[i]}>{confirmation.names[i]}</bdi>{" "}
								#{id}
							</div>
						))}
					</div>
					<p>
						{confirmation.action.expected.length > 1 &&
							"Includes all descendants. "}
						Undo in Nodes.
					</p>
					<div className="choices">
						<button type="button" onClick={dismiss}>
							Cancel
						</button>
						<button
							type="button"
							className="delete"
							onClick={() => {
								dismiss();
								workspace.change(confirmation.action, confirmation.treeVersion);
							}}
						>
							Delete
						</button>
					</div>
				</TreeDialog>
			)}
		</>
	);
}
