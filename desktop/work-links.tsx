import { useState } from "react";
import { useDialog } from "./conversation-actions";
import { HereDetail } from "./HereDetail";
import { Reference } from "./reference";
import { Summary } from "./summary";
import { nameOf, outline } from "./tree";
import type { Conversation, Workspace } from "./workspace";
import "./work-links.css";

export type Stretch = {
	id: number;
	node: number;
	opened: number | null;
	first: string | null;
	ended: number | null;
	last: string | null;
};
export type WorkChange = {
	rig: string;
	node: number;
	previous: number | null;
	open: boolean;
};

export function WorkNodes({
	workspace,
	row,
}: {
	workspace: Workspace;
	row: Conversation;
}) {
	const [show, set] = useState(false);
	return (
		<>
			<button
				type="button"
				className="work-button"
				aria-label="Working nodes"
				onClick={() => set(true)}
			>
				Nodes · {row.nodes.length}
			</button>
			{show && (
				<Picker workspace={workspace} row={row} close={() => set(false)} />
			)}
		</>
	);
}

function Picker({
	workspace,
	row,
	close,
}: {
	workspace: Workspace;
	row: Conversation;
	close: () => void;
}) {
	const dialog = useDialog();
	const [text, find] = useState("");
	const [busy, wait] = useState(false);
	const [error, warn] = useState("");
	const tree = outline(workspace.pages, new Set<number>());
	const visible = workspace.pages
		.map((page) => {
			const path = [page.id, ...tree.ancestors(page.id)]
				.reverse()
				.map((id) => tree.byId.get(id))
				.filter((p) => p !== undefined)
				.map(nameOf)
				.join(" › ");
			return { page, path, active: row.nodes.includes(page.id) };
		})
		.filter(({ path }) =>
			path.toLowerCase().includes(text.trim().toLowerCase()),
		)
		.sort((a, b) => Number(b.active) - Number(a.active));
	async function change(node: number, open: boolean) {
		wait(true);
		warn("");
		const previous = row.stretches?.find((s) => s.node === node)?.id ?? null;
		try {
			const changed = await window.pages.workLink({
				rig: row.key,
				node,
				previous,
				open,
			});
			if (!changed)
				warn("This link changed. Check the current nodes before trying again.");
		} catch {
			warn("Change unconfirmed. Check the saved nodes before trying again.");
		} finally {
			wait(false);
		}
	}
	return (
		<dialog
			ref={dialog}
			aria-label="Working nodes"
			className="work-picker"
			onCancel={close}
		>
			<div>
				<strong>
					<Reference chat={row} />
				</strong>
				<button type="button" onClick={close}>
					Done
				</button>
			</div>
			<p>Where this conversation works. Ending a link keeps its history.</p>
			<input
				type="search"
				placeholder="Find a node"
				aria-label="Find a working node"
				value={text}
				onChange={(e) => find(e.target.value)}
			/>
			{error && <p role="alert">{error}</p>}
			<section>
				{!visible.length && <p>No matching nodes</p>}
				{visible.map(({ page, path, active }) => (
					<div key={page.id}>
						<Reference node={{ title: path, id: page.id }} />
						<button
							type="button"
							disabled={busy || !workspace.canManage}
							aria-label={`${active ? "End link to" : "Work on"} ${path}`}
							onClick={() => change(page.id, !active)}
						>
							{active ? "End link" : "Work here"}
						</button>
					</div>
				))}
			</section>
		</dialog>
	);
}

export function EarlierWork({
	workspace,
	node,
}: {
	workspace: Workspace;
	node: number;
}) {
	const groups = new Map<
		string,
		{ row: Conversation; end: number; visit: number }[]
	>();
	const states = workspace.see.snapshot?.rows;
	for (const row of workspace.conversations) {
		if (!row.bound || row.provider !== "codex" || row.nodes.includes(node))
			continue;
		const stretch = row.stretches?.find((s) => s.node === node);
		if (stretch?.ended == null) continue;
		const state = states?.find((s) => s.id === String(row.number));
		const group =
			state && ["Working", "Waiting", "Asleep"].includes(state.activity)
				? "Moved elsewhere"
				: "Older";
		const list = groups.get(group) ?? [];
		list.push({ row, end: stretch.ended, visit: stretch.id });
		groups.set(group, list);
	}
	return (
		<>
			{["Moved elsewhere", "Older"].map((name) => {
				const group = groups.get(name);
				return (
					group && (
						<details className="earlier-work" key={name}>
							<Summary>
								{name} · {group.length}
							</Summary>
							{group
								.sort((a, b) => b.end - a.end)
								.map(({ row, end, visit }) => (
									<button
										type="button"
										key={row.key}
										onClick={() => workspace.middle(row.key, false, visit)}
									>
										<HereDetail
											row={row}
											state={states?.find((s) => s.id === String(row.number))}
											until={end}
										/>
									</button>
								))}
						</details>
					)
				);
			})}
		</>
	);
}
