import { useEffect, useState } from "react";
import { openMode } from "../dashboard/contract";
import { Stamp } from "../date";
import { folders, useFolderRefresh } from "../folders";
import type { Workspace } from "../workspace";
import "./git.css";

type Changes = {
	entries: [string, string][];
	limited: boolean;
	patch: string | null;
};
export type ReadChanges = (request: {
	node: number;
	checkout: string;
	committed: boolean;
	file: string | null;
}) => Promise<Changes>;

function Patch({ text }: { text: string }) {
	const lines = text.split("\n");
	if (lines.length > 3000) return <pre>{text}</pre>;
	let offset = 0;
	return (
		<pre>
			{lines.map((line) => {
				const key = offset;
				offset += line.length + 1;
				const kind = line.startsWith("+")
					? "added"
					: line.startsWith("-")
						? "removed"
						: line.startsWith("@@")
							? "hunk"
							: undefined;
				return (
					<span className={kind} key={key}>
						{line}
						{"\n"}
					</span>
				);
			})}
		</pre>
	);
}
function Comparison({
	node,
	checkout,
	refresh,
}: {
	node: number;
	checkout: string;
	refresh: number;
}) {
	const [committed, compare] = useState(false);
	const [file, select] = useState<string | null>(null);
	const [result, set] = useState<{ refresh: number; data: Changes | null }>();
	const data = result?.refresh === refresh ? result.data : undefined;
	useEffect(() => {
		let active = true;
		window.pages.nodeGit({ node, checkout, committed, file }).then(
			(value) => {
				if (active) set({ refresh, data: value });
			},
			() => {
				if (active) set({ refresh, data: null });
			},
		);
		return () => {
			active = false;
		};
	}, [node, checkout, committed, file, refresh]);
	function choose(branch: boolean, name: string | null) {
		if (branch === committed && name === file) return;
		compare(branch);
		select(name);
		set(undefined);
	}
	return (
		<>
			<div className="git-controls">
				<button
					type="button"
					aria-current={!committed}
					onClick={() => choose(false, null)}
				>
					Local vs HEAD
				</button>
				<button
					type="button"
					aria-current={committed}
					onClick={() => choose(true, null)}
				>
					Commits since main
				</button>
			</div>
			{file && (
				<button type="button" onClick={() => choose(committed, null)}>
					← Changed files
				</button>
			)}
			{data === undefined ? (
				<p>Reading changes…</p>
			) : !data ? (
				<p>
					{file
						? "Patch unavailable. The file may have changed or exceeded 256 KiB."
						: committed
							? "Cannot compare with local main. Check that both branches share a commit."
							: "Cannot compare with HEAD. Check the checkout and its first commit."}
				</p>
			) : file ? (
				<>
					<h3>{file}</h3>
					<Patch text={data.patch || "No remaining changes"} />
				</>
			) : (
				<>
					{!data.entries.length && (
						<p>
							{committed
								? "No file changes since branching from main."
								: "No local changes."}
						</p>
					)}
					{data.entries.map(([status, name]) => (
						<button
							className="git-entry"
							type="button"
							key={name}
							disabled={status === "?"}
							onClick={() => choose(committed, name)}
						>
							<b>{status === "?" ? "New" : status}</b>
							<bdi>{name}</bdi>
						</button>
					))}
					{data.limited && <p>Showing the first 500 paths.</p>}
					{data.entries.some(([code]) => code === "?") && (
						<p>New files are untracked. Only their names are shown.</p>
					)}
				</>
			)}
		</>
	);
}
function WorkspaceScan() {
	useFolderRefresh();
	return null;
}

export function Git({
	workspace,
	node,
}: {
	workspace: Workspace;
	node: number;
}) {
	const [path, select] = useState("");
	const [refresh, reload] = useState(0);
	const roots = folders(workspace).filter((f) =>
		f.uses.some((u) => u.nodes.includes(node)),
	);
	const folder = roots.find((f) => f.path === path) ?? roots[0];
	return (
		<section className="node-git" aria-label="Project Git">
			<WorkspaceScan key={refresh} />
			<div className="git-controls">
				{roots.length > 1 ? (
					<select
						aria-label="Checkout"
						value={folder.path}
						onChange={(e) => select(e.target.value)}
					>
						{roots.map((f) => (
							<option key={f.path} value={f.path}>
								{f.title}
							</option>
						))}
					</select>
				) : (
					<strong>{folder?.title ?? "Project Git"}</strong>
				)}
				<button type="button" onClick={() => reload(refresh + 1)}>
					Refresh
				</button>
			</div>
			{!folder ? (
				<p>No project checkouts recorded for this node.</p>
			) : (
				<>
					<div className="git-path">{folder.path}</div>
					{folder.info ? (
						<div>
							<strong>{folder.info.branch}</strong>
							<br />
							{folder.info.dirty ? "Uncommitted changes" : "Clean"}
							{folder.info.merged === null
								? ""
								: folder.info.merged
									? " · Merged into main"
									: " · Not merged into main"}
						</div>
					) : (
						"Checkout unavailable"
					)}
					{folder.checked > 0 && (
						<small>
							Checked <Stamp at={folder.checked * 1000} />
						</small>
					)}
					<div className="git-chats">
						Used by{" "}
						{folder.uses
							.filter((u) => u.nodes.includes(node))
							.map((u) => {
								const chat = workspace.conversations.find(
									(c) => String(c.number) === u.id,
								);
								return (
									<button
										key={u.id}
										type="button"
										disabled={!chat}
										onClick={(e) =>
											chat && workspace.openChat(chat.key, openMode(e))
										}
									>
										#{u.id}
									</button>
								);
							})}
					</div>
					{folder.info && (
						<Comparison
							key={folder.path}
							refresh={refresh}
							node={node}
							checkout={folder.path}
						/>
					)}
				</>
			)}
		</section>
	);
}
