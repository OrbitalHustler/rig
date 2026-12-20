import { useLayoutEffect, useRef, useState } from "react";
import "./tab-bar.css";
import { Icon } from "./icon";
import { indexTree, nameOf } from "./tree";
import type { Page, Workspace } from "./workspace";

function revealMatch(node: HTMLButtonElement | null) {
	node?.scrollIntoView({ block: "nearest" });
}

function revealTab(node: HTMLDivElement | null) {
	if (!node?.parentElement) return;
	const reveal = () =>
		node.scrollIntoView({ block: "nearest", inline: "nearest" });
	reveal();
	const observer = new ResizeObserver(reveal);
	observer.observe(node);
	observer.observe(node.parentElement);
	return () => observer.disconnect();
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
	const dialog = useRef<HTMLDialogElement>(null);
	const [query, setQuery] = useState("");
	const [cursor, setCursor] = useState(0);
	const matches = workspace.pages.filter((p) =>
		nameOf(p).toLowerCase().includes(query.trim().toLowerCase()),
	);
	useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
	function choose(page: Page) {
		close();
		workspace.select(page.id);
	}
	return (
		<dialog
			ref={dialog}
			className="finder"
			aria-label="Quick open"
			onCancel={close}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			<div className="query">
				<Icon name="search" />
				<input
					aria-label="Search page titles"
					placeholder="Search page titles…"
					value={query}
					onChange={(e) => {
						setQuery(e.target.value);
						setCursor(0);
					}}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing || !matches.length) return;
						if (e.key === "Enter") {
							e.preventDefault();
							choose(matches[cursor]);
						}
						if (e.key === "ArrowUp" || e.key === "ArrowDown") {
							e.preventDefault();
							setCursor(
								(cursor + (e.key === "ArrowUp" ? -1 : 1) + matches.length) %
									matches.length,
							);
						}
					}}
				/>
				<button type="button" aria-label="Close search" onClick={close}>
					Esc
				</button>
			</div>
			<div key={query} className="matches">
				{matches.length ? (
					matches.map((page, i) => (
						<button
							type="button"
							key={page.id}
							ref={cursor === i ? revealMatch : null}
							className={cursor === i ? "highlight" : ""}
							onClick={() => choose(page)}
						>
							<Icon name="page" />
							<span>
								{nameOf(page)}
								<span>{path(page) || "Root"}</span>
							</span>
							<small>#{page.id}</small>
						</button>
					))
				) : (
					<p>No matching pages</p>
				)}
			</div>
		</dialog>
	);
}

export function TabBar({ workspace }: { workspace: Workspace }) {
	const { navigation, active, pages, collapsed, canNavigate } = workspace;
	const tabs = navigation.tabs;
	const [search, setSearch] = useState(false);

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
		return () => window.removeEventListener("keydown", key, true);
	}, [workspace, canNavigate]);
	return (
		<>
			<div className="tabline">
				<div
					className="tabs"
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
								className={current ? "tab current" : "tab"}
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
			</div>
			<div className="location">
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
				<div className="crumb">
					{active && (
						<>
							{active.parent !== null && <span>{path(active)}　›</span>}
							<b>{nameOf(active)}</b>
						</>
					)}
				</div>
				<button
					type="button"
					disabled={!canNavigate}
					aria-label="Quick open"
					title="Search page titles (Ctrl+K)"
					onClick={() => setSearch(true)}
				>
					<Icon name="search" />
					Quick open <kbd>Ctrl K</kbd>
				</button>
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
