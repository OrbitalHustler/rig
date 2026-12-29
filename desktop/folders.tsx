import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDialog } from "./conversation-actions";
import { Badge } from "./dashboard/Badge";
import { Stamp } from "./date";
import { Icon } from "./icon";
import { Reference } from "./reference";
import { Summary } from "./summary";
import type { Workspace } from "./workspace";
import "./folders.css";

export type Folder = {
	path: string;
	checked: number;
	info: null | {
		repo: string | null;
		branch: string;
		dirty: boolean;
		merged: boolean | null;
	};
	uses: { id: string; nodes: number[]; at: number | null }[];
};
function priority({ info }: Folder) {
	return info?.dirty ? 0 : info?.merged === false ? 1 : info?.merged ? 3 : 2;
}
export const openFolder = (f: Folder) => priority(f) !== 3;
const leaf = (path: string) => path.split("/").at(-1) || path;
export function folders(workspace: Workspace) {
	const all = workspace.see.snapshot?.workspaces ?? [];
	return all
		.map((f) => {
			const name = leaf(f.path);
			const prefix = f.info?.repo ?? leaf(f.path.slice(0, -name.length - 1));
			const title = all.some((g) => g !== f && leaf(g.path) === name)
				? `${prefix} / ${name}`
				: name;
			return {
				...f,
				title,
				uses: f.uses.toSorted((a, b) => (b.at ?? 0) - (a.at ?? 0)),
			};
		})
		.sort(
			(a, b) => priority(a) - priority(b) || a.title.localeCompare(b.title),
		);
}
type Root = ReturnType<typeof folders>[number];
function condition(f: Folder) {
	if (!f.info) return "Unavailable";
	if (f.info.dirty) return "Uncommitted";
	if (f.info.merged === null) return "Base unknown";
	return f.info.merged ? "Merged into main" : "Not merged";
}
function Card({
	workspace,
	folder,
	close,
}: {
	workspace: Workspace;
	folder: Root;
	close: () => void;
}) {
	const dialog = useDialog();
	const [feedback, set] = useState("");
	const { path, title, checked, info, uses } = folder;
	return (
		<dialog
			ref={dialog}
			className="folder-card"
			aria-label={title}
			onCancel={close}
		>
			<header>
				<Icon name="folder" />
				<h2>{title}</h2>
				<button type="button" aria-label="Close workspace" onClick={close}>
					<Icon name="close" />
				</button>
			</header>
			<div className="folder-path">
				<bdi>{path}</bdi>
				<button
					type="button"
					onClick={async () => {
						try {
							await window.pages.copyFolder(path);
							set("Copied");
						} catch {
							set("Couldn’t copy");
						}
					}}
				>
					Copy path
				</button>
			</div>
			<output>{feedback}</output>
			<div className="folder-status">
				{info ? (
					<>
						<bdi>{info.branch}</bdi> ·{" "}
						{info.dirty ? "Uncommitted changes" : "Clean"} ·{" "}
						{info.merged === null
							? "Base unknown"
							: info.merged
								? "Merged into main"
								: "Not merged into main"}
					</>
				) : (
					"Unavailable"
				)}
			</div>
			{checked > 0 && (
				<small>
					Checked <Stamp at={checked * 1000} />
				</small>
			)}
			<h3>Used here</h3>
			{uses.map((u) => {
				const chat = workspace.conversations.find(
					(c) => String(c.number) === u.id,
				);
				const state = workspace.see.snapshot?.rows.find((r) => r.id === u.id);
				return (
					<div className="folder-user" key={u.id}>
						<Reference chat={chat ?? { number: Number(u.id) }} state={state} />
						{u.at ? <Stamp at={u.at} /> : <small>Launch folder</small>}
					</div>
				);
			})}
		</dialog>
	);
}
export function FolderList({
	workspace,
	roots,
}: {
	workspace: Workspace;
	roots: Root[];
}) {
	useFolderRefresh();
	return <FolderButtons workspace={workspace} roots={roots} />;
}
export function useFolderRefresh() {
	useEffect(() => {
		let done = false;
		let timer: number;
		async function poll(refresh: boolean) {
			const more = await window.pages
				.workspaces(refresh)
				.catch(() => undefined);
			if (!done && more !== false)
				timer = window.setTimeout(() => poll(more === undefined), 1500);
		}
		void poll(true);
		return () => {
			done = true;
			clearTimeout(timer);
		};
	}, []);
}

function FolderButtons({
	workspace,
	roots,
	chips = false,
}: {
	workspace: Workspace;
	roots: Root[];
	chips?: boolean;
}) {
	const [path, select] = useState<string>();
	const selected = roots.find((f) => f.path === path);
	const row = (folder: Root) => {
		const { title, info, uses } = folder;
		const status = condition(folder);
		const names = uses.map(
			(u) =>
				workspace.conversations.find((c) => String(c.number) === u.id)?.name ||
				`#${u.id}`,
		);
		const last = uses[0];
		return (
			<button
				key={folder.path}
				type="button"
				className={chips ? "folder-chip" : "folder-row"}
				aria-haspopup="dialog"
				data-rank={priority(folder)}
				onClick={() => select(folder.path)}
				title={[folder.path, info?.branch, status, ...names]
					.filter(Boolean)
					.join("\n")}
			>
				<Icon name="folder" />
				<span>
					<bdi>{title}</bdi>
				</span>
				{!chips && last && (
					<span className="folder-people">
						<Badge
							row={
								workspace.see.snapshot?.rows.find((r) => r.id === last.id) ?? {
									id: last.id,
									agent: "codex",
								}
							}
						/>

						{uses.length > 1 && <small>+{uses.length - 1}</small>}
					</span>
				)}
			</button>
		);
	};
	const finished = roots.filter((f) => priority(f) === 3);
	return (
		<>
			{chips ? (
				<Chips roots={roots} workspace={workspace}>
					{roots.map(row)}
				</Chips>
			) : (
				<div className="folder-list">
					{!roots.length && <p>No known workspaces</p>}
					{roots.filter((f) => priority(f) !== 3).map(row)}
					{finished.length > 0 && (
						<details>
							<Summary>Finished · {finished.length}</Summary>
							{finished.map(row)}
						</details>
					)}
				</div>
			)}
			{selected && (
				<Card
					workspace={workspace}
					folder={selected}
					close={() => select(undefined)}
				/>
			)}
		</>
	);
}
export function FolderChips({
	workspace,
	node,
	chat,
}: {
	workspace: Workspace;
	node?: number;
	chat?: string;
}) {
	const roots = folders(workspace)
		.filter(openFolder)
		.filter((f) =>
			f.uses.some((u) =>
				node !== undefined ? u.nodes.includes(node) : u.id === chat,
			),
		);
	return roots.length ? (
		<FolderButtons workspace={workspace} roots={roots} chips />
	) : null;
}
function Chips({
	roots,
	workspace,
	children,
}: {
	roots: Root[];
	workspace: Workspace;
	children: React.ReactNode;
}) {
	const bar = useRef<HTMLDivElement>(null);
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const el = bar.current;
		if (!el) return;
		const buttons = Array.from(
			el.querySelectorAll<HTMLElement>(".folder-chip"),
		);
		const more = el.querySelector<HTMLElement>(".folder-more");
		if (!more) return;
		const fit = () => {
			for (const b of buttons) b.style.display = "";
			more.style.display = "none";
			if (el.scrollWidth <= el.clientWidth) return;
			more.style.display = "";
			for (let i = buttons.length - 1; i >= 0; i--) {
				buttons[i].style.display = "none";
				more.textContent = `${buttons.length - i} more`;
				if (el.scrollWidth <= el.clientWidth) break;
			}
		};
		fit();
		const observer = new ResizeObserver(fit);
		observer.observe(el);
		return () => observer.disconnect();
	});
	return (
		<>
			<div className="folder-chips" ref={bar}>
				{children}
				<button
					type="button"
					className="folder-more"
					aria-haspopup="dialog"
					onClick={() => dialog.current?.showModal()}
				>
					More
				</button>
			</div>
			<dialog ref={dialog} className="folder-card" aria-label="Open workspaces">
				<header>
					<h2>Open workspaces</h2>
					<button
						type="button"
						aria-label="Close list"
						onClick={() => dialog.current?.close()}
					>
						<Icon name="close" />
					</button>
				</header>
				<FolderButtons roots={roots} workspace={workspace} />
			</dialog>
		</>
	);
}
