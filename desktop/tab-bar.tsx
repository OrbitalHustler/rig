import { useLayoutEffect } from "react";
import { revealTab } from "./reveal";
import "./tab-bar.css";
import { Finder } from "./finder";
import { Icon } from "./icon";
import { indexTree, nameOf } from "./tree";
import type { Page, Workspace } from "./workspace";

const pageSearch = "Search page titles or #ID";

function matchingPages(pages: readonly Page[], query: string) {
	const digits = /^#?(\d+)$/.exec(query)?.[1];
	const byTitle = (page: Page) => nameOf(page).toLowerCase().includes(query);
	if (!digits) return pages.filter(byTitle);

	const exact: Page[] = [];
	const prefixes: Page[] = [];
	const suffixes: Page[] = [];
	const partial: Page[] = [];
	const titles: Page[] = [];
	for (const page of pages) {
		const id = String(page.id);
		if (id === digits) exact.push(page);
		else if (id.startsWith(digits)) prefixes.push(page);
		else if (id.endsWith(digits)) suffixes.push(page);
		else if (id.includes(digits)) partial.push(page);
		else if (byTitle(page)) titles.push(page);
	}
	return exact.concat(prefixes, suffixes, partial, titles);
}

function QuickOpen({
	workspace,
	path,
	close,
}: {
	workspace: Workspace;
	path: (page: Page) => string;
	close: () => void;
}) {
	return (
		<Finder
			title="Quick open"
			search={pageSearch}
			empty="No matching pages"
			items={workspace.pages}
			getMatches={matchingPages}
			close={close}
			choose={(page) => workspace.select(page.id)}
			background={(page) => workspace.select(page.id, true)}
			render={(page) => (
				<>
					<Icon name="page" />
					<span>
						{nameOf(page)}
						<span>{path(page) || "Root"}</span>
					</span>
					<small>#{page.id}</small>
				</>
			)}
		/>
	);
}

export function TabBar({
	workspace,
	search,
	setSearch,
}: {
	workspace: Workspace;
	search: boolean;
	setSearch: (b: boolean) => void;
}) {
	const { navigation, active, pages, collapsed, canNavigate } = workspace;
	const tabs = navigation.tabs;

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
				e.shiftKey ||
				e.metaKey ||
				(e.ctrlKey && e.altKey) ||
				(!e.ctrlKey && !e.altKey) ||
				document.querySelector("dialog[open]")
			)
				return;
			const key = e.key.toLowerCase();
			if (e.ctrlKey && (key === "k" || key === "p")) {
				e.preventDefault();
				setSearch(true);
			} else if (e.ctrlKey && key === "w" && workspace.active) {
				e.preventDefault();
				if (!e.repeat) workspace.closeTab(workspace.active.id);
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
		window.addEventListener("keydown", key, true);
		return () => {
			window.removeEventListener("keydown", key, true);
		};
	}, [workspace, canNavigate, setSearch]);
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
					aria-current={
						navigation.dashboard || navigation.selected === "all" || undefined
					}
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
				<div
					className="frame-tabs tabs"
					role="tablist"
					aria-label="Open pages"
					onWheel={(e) => {
						if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
					}}
				>
					{tabs.map((page) => {
						const name = nameOf(page);
						const current = active?.id === page.id;
						const failed = workspace.drafts.failed.has(page.id);
						return (
							<div
								ref={current ? revealTab : null}
								key={page.id}
								className={current ? "frame-tab tab current" : "frame-tab tab"}
							>
								<button
									type="button"
									role="tab"
									aria-selected={current}
									title={`${path(page)}${page.parent === null ? "" : "  ›  "}${name} · #${page.id}`}
									onClick={() => workspace.select(page.id)}
									onAuxClick={(e) => {
										if (e.button === 1) workspace.closeTab(page.id);
									}}
								>
									{failed ? (
										<strong aria-hidden="true">!</strong>
									) : (
										<Icon name="page" />
									)}
									<span>{name}</span>
								</button>
								<button
									type="button"
									title="Close tab"
									aria-label={`Close ${name}`}
									onClick={() => workspace.closeTab(page.id)}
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
					aria-label="New sibling page"
					title="New sibling page"
					disabled={!workspace.canManage}
					onClick={() => workspace.create(active?.parent ?? null)}
				>
					<Icon name="plus" />
				</button>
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
			{search && canNavigate && (
				<QuickOpen
					workspace={workspace}
					path={path}
					close={() => setSearch(false)}
				/>
			)}
		</>
	);
}
