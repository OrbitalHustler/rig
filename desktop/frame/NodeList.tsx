import { marked } from "marked";
import { memo, type RefObject, useContext, useMemo } from "react";
import { Actions } from "../marks";
import type { ShowMenu } from "../node-tree";
import { Nodes } from "../nodes/Nodes";

import type { Workspace } from "../workspace";

function unchecked(body: string) {
	let total = 0;
	marked.walkTokens(marked.lexer(body), (token) => {
		if (token.type === "list_item" && token.task && !token.checked) total++;
	});
	return total;
}
export const NodeList = memo(
	function NodeList({
		workspace,
		menu,
	}: {
		workspace: Workspace;
		menu: RefObject<ShowMenu | null>;
		visible: boolean;
	}) {
		const marks = useContext(Actions);
		const { pages, directory: conversations, scope } = workspace;
		const tasks = useMemo(
			() => new Map(pages.map((p) => [String(p.id), unchecked(p.body)])),
			[pages],
		);
		const tree = scope.tree.map((n) => ({ ...n, tasks: tasks.get(n.id) ?? 0 }));
		const rows = new Map(conversations.map((r) => [String(r.number), r]));
		const people = (workspace.dashboard?.rows ?? []).flatMap((row) => {
			const chat = rows.get(row.id);
			return row.activity !== "Done"
				? [
						{
							...row,
							nodes: (
								chat?.nodes.map(String) ??
								row.nodes.flatMap((p) => p.slice(-1).map((n) => n.id))
							).filter((id) => scope.ids.has(id)),
						},
					]
				: [];
		});
		return (
			<Actions.Provider
				value={(target) => (
					<>
						{marks(target, "node")}
						<button
							type="button"
							className="node-options"
							aria-label={`Actions for ${target.name}`}
							disabled={!workspace.canManage}
							onClick={(e) => {
								const rect = e.currentTarget.getBoundingClientRect();
								menu.current?.(Number(target.id), rect.left, rect.bottom);
							}}
						>
							···
						</button>
					</>
				)}
			>
				<Nodes
					snapshot={{ tree, people }}
					open={(target, mode) => {
						if (target.kind === "node") {
							workspace.select(Number(target.id), mode === "background");
							if (mode === "compose")
								document
									.querySelector<HTMLButtonElement>(
										".node-work:not([data-flank]) .make-conversation",
									)
									?.click();
						} else {
							const row = rows.get(target.id);
							if (row && !row.bound && !row.ready) workspace.panel(null);
							else if (row)
								workspace.openChat(
									row.key,
									mode === "compose" ? undefined : mode,
								);
						}
					}}
				/>
			</Actions.Provider>
		);
	},
	(_, next) => !next.visible,
);
