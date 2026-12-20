import {
	type DragEvent,
	type KeyboardEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Icon } from "./icon";

import { indexTree, nameOf, type Placement } from "./tree";
import type { Page, Workspace } from "./workspace";

const moves = [
	["up", "Move up", "ArrowUp", "↑"],
	["down", "Move down", "ArrowDown", "↓"],
	["indent", "Indent", "ArrowRight", "→"],
	["outdent", "Outdent", "ArrowLeft", "←"],
] as const;
type Menu = { id: number; x: number; y: number };
type Indicator = { id: number | null; placement: Placement };

function ContextMenu({
	menu,
	close,
	children,
}: {
	menu: Menu;
	close: () => void;
	children: React.ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		dialog.showModal();

		dialog.style.left = `clamp(6px, ${menu.x}px, 100vw - ${dialog.offsetWidth + 6}px)`;
		dialog.style.top = `clamp(6px, ${menu.y}px, 100vh - ${dialog.offsetHeight + 6}px)`;
		return () => dialog.close();
	}, [menu]);
	return (
		<dialog
			ref={ref}
			aria-label="Page actions"
			onCancel={close}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			<div className="commands">{children}</div>
		</dialog>
	);
}

export function revealPage(row: HTMLElement | null) {
	row?.scrollIntoView({ block: "nearest" });
}

export function PageTree({ workspace }: { workspace: Workspace }) {
	const { pages, active, collapsed, failure, busy } = workspace;
	const tree = indexTree(pages, collapsed);
	const [menu, setMenu] = useState<Menu>();
	const source = useRef<number | null>(null);
	const [indicator, setIndicator] = useState<Indicator>();
	const dismiss = () => setMenu(undefined);
	const enabled = workspace.canManage;
	const menuPage = menu && tree.byId.get(menu.id);
	useLayoutEffect(() => {
		if (!enabled) {
			setMenu(undefined);
			source.current = null;
			setIndicator(undefined);
		}
	}, [enabled]);
	function openMenu(id: number, x: number, y: number) {
		if (!workspace.canManage || !tree.byId.has(id)) return;
		document.getElementById(`page-${id}`)?.focus();
		setMenu({ id, x, y });
	}
	function key(event: KeyboardEvent<HTMLButtonElement>, page: Page) {
		const arrow = moves.find(([, , key]) => key === event.key);
		if (event.altKey && arrow) {
			event.preventDefault();
			const move = tree.step(page, arrow[0]);
			if (move) workspace.change(move);
		} else if (event.key === "Delete") {
			event.preventDefault();
			if (!event.repeat) workspace.change({ kind: "delete", id: page.id });
		} else if (event.shiftKey && event.key === "F10") {
			event.preventDefault();
			const rect = event.currentTarget.getBoundingClientRect();
			openMenu(page.id, rect.left, rect.bottom);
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
			<ul>
				{tree.children.get(parent)?.map((page) => {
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
								style={{ paddingLeft: `min(${depth * 14}px, 32%)` }}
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
										source.current = page.id;
										e.dataTransfer.effectAllowed = "move";
										e.dataTransfer.setData(
											"application/x-rig-page",
											String(page.id),
										);
									}}
									onDragEnd={endDrag}
									ref={current ? revealPage : null}
									aria-current={current ? "page" : undefined}
									disabled={!!failure && !workspace.canNavigate}
									title={name}
									onAuxClick={(e) => {
										if (e.button === 1) workspace.select(page.id, true);
									}}
									onClick={() => workspace.select(page.id)}
								>
									<Icon name="page" />
									<span>{name}</span>
								</button>
								<button
									type="button"
									className="add"
									title="Add sibling"
									aria-label={`Add sibling to ${name}`}
									disabled={!!failure}
									onClick={() => workspace.create(page.parent)}
								>
									<Icon name="sibling" />
								</button>
								<button
									type="button"
									className="add"
									title="Add child"
									aria-label={`Add child to ${name}`}
									disabled={!!failure}
									onClick={() => workspace.create(page.id)}
								>
									<Icon name="child" />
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
				<hr />
				{moves.map(([direction, label, , symbol]) => {
					const move = tree.step(page, direction);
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
					onClick={() =>
						run(() => workspace.change({ kind: "delete", id: page.id }))
					}
				>
					{tree.children.has(page.id) ? "Delete subtree" : "Delete page"}
					<kbd>Del</kbd>
				</button>
			</>
		);
	}
	return (
		<>
			<nav
				aria-label="Pages"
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
					if (drop) workspace.change(drop.move);
				}}
			>
				{branch(null, 0)}
			</nav>
			{enabled && menu && menuPage && (
				<ContextMenu menu={menu} close={dismiss}>
					{commands(menuPage)}
				</ContextMenu>
			)}
		</>
	);
}
