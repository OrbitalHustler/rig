import { useLayoutEffect, useRef, useState } from "react";
import { isPreview } from "./navigation";
import { revealTab } from "./reveal";
import "./tab-bar.css";
import { Jump } from "./frame/Panels";
import { Pins } from "./frame/Pins";
import { Icon } from "./icon";
import { indexTree, nameOf } from "./tree";
import type { Page, Workspace } from "./workspace";

export function TabBar({
	workspace,
	search,
	setSearch,
}: {
	workspace: Workspace;
	search: boolean;
	setSearch: (b: boolean) => void;
}) {
	const { navigation, pages, collapsed, canNavigate } = workspace;
	const tabs = navigation.visible.filter((id) => typeof id !== "number");
	const [notice, report] = useState("");
	const [rename, edit] = useState<(typeof tabs)[number]>();
	const chats = new Map(workspace.conversations.map((row) => [row.key, row]));

	const active = workspace.active;
	const path = active ? nodePath(indexTree(pages, collapsed), active) : "";
	useLayoutEffect(() => {
		if (!canNavigate) setSearch(false);

		function key(e: KeyboardEvent) {
			if (
				!workspace.canNavigate ||
				e.defaultPrevented ||
				e.isComposing ||
				(e.shiftKey && !e.altKey) ||
				e.metaKey ||
				(e.ctrlKey && e.altKey) ||
				(!e.ctrlKey && !e.altKey) ||
				document.querySelector("dialog[open]")
			)
				return;
			const key = e.key.toLowerCase();
			if (e.altKey && e.shiftKey) {
				const { spaces, current } = workspace;
				const delta = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
				const i = delta
					? (spaces.indexOf(current) + spaces.length + delta) % spaces.length
					: Number(e.code.match(/^Digit([1-9])$/)?.[1]) - 1;
				const target = spaces[i];
				if (target) {
					e.preventDefault();
					workspace.switchSpace(target.choice.id);
				}
				return;
			}
			if (e.altKey && e.code === "Backquote") {
				e.preventDefault();
				if (workspace.previous) workspace.switchSpace(workspace.previous);
			} else if (e.altKey && /^[1-9]$/.test(key)) {
				const tab = workspace.navigation.visible[Number(key) - 1];
				if (tab) {
					e.preventDefault();
					workspace.selectTab(tab);
				}
			} else if (e.altKey && (key === "c" || key === "v")) {
				e.preventDefault();
				workspace.showDashboard(key === "v");
			} else if (e.ctrlKey && (key === "k" || key === "p")) {
				e.preventDefault();
				setSearch(true);
			} else if (
				(e.ctrlKey || e.altKey) &&
				key === "w" &&
				(workspace.active || navigation.middle || navigation.preview)
			) {
				e.preventDefault();
				const tab = navigation.selected;
				if (
					!e.repeat &&
					tab &&
					(typeof tab === "number" ||
						(tab !== "dashboard" && tab !== "all" && tab !== "nodes"))
				)
					workspace.closeTab(tab);
			} else if (
				e.altKey &&
				(key === "arrowleft" || key === "arrowright") &&
				!(e.target instanceof Element && e.target.closest("button.page"))
			) {
				e.preventDefault();
				e.stopPropagation();
				workspace.travel(key === "arrowleft" ? "back" : "forward");
			}
		}
		// Reserve navigation shortcuts before CodeMirror handles caret movement.
		function mouse(e: MouseEvent) {
			if (e.button !== 3 && e.button !== 4) return;
			e.preventDefault();
			if (!document.querySelector("dialog[open]"))
				workspace.travel(e.button === 3 ? "back" : "forward");
		}
		window.addEventListener("mouseup", mouse, true);
		window.addEventListener("keydown", key, true);
		return () => {
			window.removeEventListener("keydown", key, true);
			window.removeEventListener("mouseup", mouse, true);
		};
	}, [workspace, canNavigate, setSearch, navigation]);
	return (
		<>
			<div className="frame-top">
				<button
					type="button"
					aria-label="Back"
					title="Back"
					disabled={!canNavigate || !navigation.back}
					onClick={() => workspace.travel("back")}
				>
					<Icon name="back" />
				</button>
				<button
					type="button"
					aria-label="Forward"
					title="Forward"
					disabled={!canNavigate || !navigation.forward}
					onClick={() => workspace.travel("forward")}
				>
					<Icon name="forward" />
				</button>

				<button
					type="button"
					className="desk"
					aria-label="Conversations"
					aria-current={navigation.dashboard || undefined}
					disabled={!canNavigate}
					onClick={() => workspace.showDashboard()}
				>
					Conversations
				</button>
				<button
					type="button"
					className="desk"
					aria-label="Nodes"
					aria-current={navigation.nodes || undefined}
					disabled={!canNavigate}
					onClick={() => workspace.showDashboard(true)}
				>
					Nodes
				</button>
				<button
					type="button"
					className="desk"
					aria-label="All conversations"
					title="All conversations"
					aria-current={navigation.selected === "all" || undefined}
					disabled={!canNavigate}
					onClick={() => workspace.showConversations()}
				>
					All
				</button>
				{active && (
					<div className="node-path" title={path}>
						{path}
					</div>
				)}
				<div
					className="frame-tabs tabs"
					role="tablist"
					aria-label="Tabs"
					onWheel={(e) => {
						if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
					}}
				>
					{tabs.map((id) => {
						const file = isPreview(id) ? id.slice(5) : undefined;
						const row =
							typeof id === "string" ? chats.get(id.slice(5)) : undefined;
						const name =
							navigation.names.get(id) ??
							file?.split("/").pop() ??
							row?.name ??
							(row ? `Codex #${row.number}` : "Unavailable");
						const current = navigation.selected === id;

						return (
							<div
								ref={current ? revealTab : null}
								key={id}
								className={current ? "frame-tab tab current" : "frame-tab tab"}
							>
								{rename === id ? (
									<TabName
										workspace={workspace}
										id={id}
										name={name}
										close={() => edit(undefined)}
									/>
								) : (
									<button
										type="button"
										role="tab"
										onDoubleClick={() => workspace.canManage && edit(id)}
										aria-selected={current}
										title={file ?? `${name} · #${row?.number ?? "?"}`}
										onClick={() => workspace.selectTab(id)}
										onAuxClick={(e) => {
											if (e.button === 1) workspace.closeTab(id);
										}}
									>
										<Icon name={file ? "page" : "chat"} />
										<span>
											{name}
											{file && workspace.updatedPreviews.has(file) && (
												<strong> · Updated</strong>
											)}
										</span>
									</button>
								)}
								{file && current && (
									<button
										type="button"
										aria-label="Preview actions"
										title="Preview actions"
										popoverTarget="preview-actions"
										className="preview-trigger"
									>
										•••
									</button>
								)}
								<button
									type="button"
									title="Close tab"
									aria-label={`Close ${name}`}
									onClick={() => workspace.closeTab(id)}
								>
									<Icon name="close" />
								</button>
							</div>
						);
					})}
				</div>
				<button
					type="button"
					className="new-tab"
					aria-label="Go to anything (+)"
					title="Go to anything"
					disabled={!canNavigate}
					onClick={() => setSearch(true)}
				>
					<Icon name="plus" />
				</button>
				{navigation.closed && (
					<button
						type="button"
						className="undo-tab"
						title="Reopen closed tab"
						onClick={() => workspace.undoClose()}
					>
						Undo
					</button>
				)}
				<Pins workspace={workspace} />
				<div className="window-controls">
					<button
						type="button"
						aria-label="Minimize"
						onClick={() => window.pages.frame("minimize")}
					>
						−
					</button>
					<button
						type="button"
						aria-label="Maximize or restore"
						onClick={() => window.pages.frame("maximize")}
					>
						□
					</button>
					<button
						type="button"
						aria-label="Close window"
						onClick={() => window.pages.frame("close")}
					>
						<Icon name="close" />
					</button>
				</div>
			</div>
			{notice && (
				<div className="jump-notice" role="status">
					{notice}
					<button type="button" onClick={() => report("")}>
						Dismiss
					</button>
				</div>
			)}
			{search && canNavigate && (
				<Jump
					list={workspace.scopes}
					go={(id) => workspace.switchSpace(id)}
					close={() => setSearch(false)}
					open={async (target, mode) => {
						const background = mode === "background";
						if (target.kind === "node")
							return workspace.select(Number(target.id), background);
						const row = chats.get(target.id);
						if (!row) return;
						if (row.bound) return workspace.middle(row.key, background);
						if (background) return;
						const reply = await workspace.conversation(
							workspace.active?.id ?? null,
							{ action: row.bound ? "open" : "check", key: row.key },
						);
						report(
							reply?.message ??
								(reply ? "" : "Conversation unavailable. Try again."),
						);
					}}
				/>
			)}
		</>
	);
}

function selectName(el: HTMLInputElement | null) {
	el?.select();
}

function nodePath(
	tree: ReturnType<typeof indexTree>,
	page: Page,
	name = nameOf(page),
) {
	return [
		...Array.from(tree.ancestors(page.id))
			.reverse()
			.map((id) => tree.byId.get(id))
			.filter((p) => p !== undefined)
			.map(nameOf),
		name,
	].join("  ›  ");
}

export function RecentNodes({
	workspace,
	pages,
	now,
}: {
	workspace: Workspace;
	pages: Page[];
	now: number;
}) {
	const { navigation, collapsed } = workspace;
	const tree = indexTree(workspace.pages, collapsed);
	const [rename, edit] = useState<number>();
	const list = useRef<HTMLDivElement>(null);
	// Keep stable slots for Alt+number and undo. Chromium follows visual order for keyboard traversal.
	const order = new Map(
		Array.from(navigation.recent.keys(), (id, i) => [id, -i - 1]),
	);
	const selected = navigation.selected;
	const visited =
		typeof selected === "number" ? navigation.recent.get(selected) : undefined;
	useLayoutEffect(() => {
		if (
			typeof selected === "number" &&
			visited !== undefined &&
			list.current?.parentElement
		)
			list.current.parentElement.scrollTop = 0;
	}, [selected, visited]);
	return (
		<div
			ref={list}
			className="recent-nodes"
			role="tablist"
			aria-orientation="vertical"
			aria-label="Recent nodes"
		>
			{pages.map((page) => {
				const id = page.id;
				const name = navigation.names.get(id) ?? nameOf(page);
				const current = navigation.selected === id;
				const timestamp = navigation.recent.get(id);
				const minutes = timestamp
					? Math.floor((now - timestamp / 1000) / 60)
					: 0;
				const age =
					minutes < 1
						? "now"
						: minutes < 60
							? `${minutes}m`
							: minutes < 1440
								? `${Math.floor(minutes / 60)}h`
								: `${Math.floor(minutes / 1440)}d`;
				return (
					<div
						key={id}
						className={current ? "tab current" : "tab"}
						style={{ order: order.get(id) }}
					>
						{rename === id ? (
							<TabName
								workspace={workspace}
								id={id}
								name={name}
								close={() => edit(undefined)}
							/>
						) : (
							<button
								type="button"
								role="tab"
								aria-selected={current}
								title={`${nodePath(tree, page, name)} · #${id}`}
								onClick={() => workspace.select(id)}
								onDoubleClick={() => workspace.canManage && edit(id)}
								onAuxClick={(e) => {
									if (e.button === 1) workspace.closeTab(id);
								}}
							>
								{workspace.drafts.failed.has(id) ? (
									<strong aria-hidden="true">!</strong>
								) : (
									<Icon name="history" />
								)}
								<span>{name}</span>
							</button>
						)}
						{timestamp && <small aria-hidden="true">{age}</small>}
						<button
							type="button"
							title="Remove from recent nodes"
							aria-label={`Close ${name}`}
							onClick={() => workspace.closeTab(id)}
						>
							<Icon name="close" />
						</button>
					</div>
				);
			})}
		</div>
	);
}

function TabName({
	workspace,
	id,
	name,
	close,
}: {
	workspace: Workspace;
	id: import("./navigation").Tab;
	name: string;
	close: () => void;
}) {
	return (
		<input
			aria-label="Tab name"
			defaultValue={name}
			ref={selectName}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Escape") {
					e.currentTarget.value = name;
					close();
				}
				if (e.key === "Enter") e.currentTarget.blur();
			}}
			onBlur={(e) => {
				close();
				if (e.target.value !== name) workspace.nameTab(id, e.target.value);
			}}
		/>
	);
}
