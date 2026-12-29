import { useLayoutEffect, useState } from "react";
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
	const tabs = navigation.visible;
	const [notice, report] = useState("");
	const [rename, edit] = useState<(typeof tabs)[number]>();
	const chats = new Map(workspace.conversations.map((row) => [row.key, row]));

	const tree = indexTree(pages, collapsed);
	function path(page: Page) {
		return [...tree.ancestors(page.id)]
			.reverse()
			.map((id) => tree.byId.get(id))
			.filter((p) => p !== undefined)
			.map(nameOf)
			.join("  ›  ");
	}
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
				<div
					className="frame-tabs tabs"
					role="tablist"
					aria-label="Tabs"
					onWheel={(e) => {
						if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
					}}
				>
					{tabs.map((id) => {
						const page = typeof id === "number" ? tree.byId.get(id) : undefined;
						const file = isPreview(id) ? id.slice(5) : undefined;
						const row =
							typeof id === "string" ? chats.get(id.slice(5)) : undefined;
						const name =
							navigation.names.get(id) ??
							file?.split("/").pop() ??
							(page
								? nameOf(page)
								: (row?.name ??
									(row ? `Codex #${row.number}` : "Unavailable")));
						const current = navigation.selected === id;
						const failed = page && workspace.drafts.failed.has(page.id);
						return (
							<div
								ref={current ? revealTab : null}
								key={id}
								className={current ? "frame-tab tab current" : "frame-tab tab"}
							>
								{rename === id ? (
									<input
										aria-label="Tab name"
										defaultValue={name}
										ref={selectName}
										onKeyDown={(e) => {
											if (e.nativeEvent.isComposing) return;
											if (e.key === "Escape") {
												e.currentTarget.value = name;
												edit(undefined);
											}
											if (e.key === "Enter") e.currentTarget.blur();
										}}
										onBlur={(e) => {
											edit(undefined);
											if (e.target.value !== name)
												workspace.nameTab(id, e.target.value);
										}}
									/>
								) : (
									<button
										type="button"
										role="tab"
										onDoubleClick={() => workspace.canManage && edit(id)}
										aria-selected={current}
										title={
											page
												? `${path(page)}${page.parent === null ? "" : "  ›  "}${name} · #${page.id}`
												: (file ?? `${name} · #${row?.number ?? "?"}`)
										}
										onClick={() => workspace.selectTab(id)}
										onAuxClick={(e) => {
											if (e.button === 1) workspace.closeTab(id);
										}}
									>
										{failed ? (
											<strong aria-hidden="true">!</strong>
										) : (
											<Icon name={page || file ? "page" : "chat"} />
										)}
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
