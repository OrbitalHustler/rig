import { marked } from "marked";
import { memo, type RefObject, useMemo } from "react";
import { Actions } from "../marks";
import type { ShowMenu } from "../node-tree";
import { Nodes } from "../nodes/Nodes";
import { nameOf } from "../tree";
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
		const { pages, conversations, see } = workspace;
		const tree = useMemo(
			() =>
				pages.map((p) => ({
					id: String(p.id),
					parent: p.parent === null ? null : String(p.parent),
					name: nameOf(p),
					tasks: unchecked(p.body),
				})),
			[pages],
		);
		const rows = new Map(
			conversations.filter((r) => r.bound).map((r) => [String(r.number), r]),
		);
		const people = (see.snapshot?.rows ?? []).flatMap((row) => {
			const chat = rows.get(row.id);
			return chat && row.activity !== "Done"
				? [{ ...row, nodes: chat.nodes.map(String) }]
				: [];
		});
		return (
			<Actions.Provider
				value={(target) => (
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
				)}
			>
				<Nodes
					snapshot={{ tree, people }}
					open={(target, mode) => {
						if (target.kind === "node") {
							workspace.select(Number(target.id), mode === "background");
							if (mode === "compose")
								document
									.querySelector<HTMLButtonElement>(".new-conversation button")
									?.focus();
						} else {
							const row = rows.get(target.id);
							if (row) workspace.middle(row.key, mode === "background");
						}
					}}
				/>
			</Actions.Provider>
		);
	},
	(_, next) => !next.visible,
);
