import { type ReactNode, useState } from "react";
import { attention } from "../dashboard/groups";
import { useSeconds } from "../date";
import { FolderList, folders, openFolder } from "../folders";
import { Icon } from "../icon";
import { NodeTree, type ShowMenu } from "../node-tree";
import { RecentNodes } from "../tab-bar";
import type { Workspace } from "../workspace";
import { ConversationRail } from "./ConversationRail";
import { conversationList } from "./conversationList";
import { Editor } from "./Panels";
import { Rail } from "./Rail";
import { spaceRows } from "./SpaceRows";
import { type Choice, choice } from "./spaces";

export function Side({
	selectedChat,
	workspace,
	menu,
	children,
	find,
}: {
	workspace: Workspace;
	selectedChat?: string;
	menu: React.RefObject<ShowMenu | null>;
	children: ReactNode;
	find: () => void;
}) {
	const { navigation, canNavigate, canManage, scopes } = workspace;
	const now = useSeconds();
	const [editing, edit] = useState<Choice>();
	const close = () => edit(undefined);
	const scope = scopes[workspace.spaces.indexOf(workspace.current)];
	const rail = navigation.rail;
	const recent = navigation.tabs;
	const roots = folders(workspace).filter(
		(f) =>
			workspace.all ||
			f.uses.some(
				(u) =>
					scope.rows.some((r) => String(r.number) === u.id) ||
					u.nodes.some((id) => scope.ids.has(String(id))),
			),
	);
	const snapshot = workspace.dashboard;
	const data = conversationList(scope, workspace.conversations, snapshot, now);
	const needs = snapshot?.rows.filter(attention) ?? [];
	const alerts = new Set(
		needs.flatMap((r) =>
			r.nodes.flatMap((path) => path.map((n) => Number(n.id))),
		),
	);
	return (
		<>
			{editing && (
				<Editor
					draft={editing}
					disabled={!canManage}
					all={scopes[0]}
					close={close}
					save={(c) => {
						if (workspace.editSpace(c)) close();
					}}
					remove={
						scopes.some((s) => s.id === editing.id)
							? () => {
									if (workspace.editSpace(editing, true)) close();
								}
							: undefined
					}
				/>
			)}
			<Rail
				add={
					<button
						type="button"
						className="rail-add"
						aria-label="New space"
						title="New space"
						disabled={!canManage}
						onClick={() => edit(choice(crypto.randomUUID(), ""))}
					>
						<Icon name="plus" />
						<span>New space</span>
					</button>
				}
				settings={navigation.rail}
				resize={(width) => workspace.resize(width)}
				onKeyDown={(e) => {
					if (
						e.ctrlKey &&
						e.key === "z" &&
						!(e.target as Element).closest("dialog,input,textarea")
					) {
						e.preventDefault();
						if (!e.repeat) workspace.restore();
					}
				}}
				controls={
					<button
						type="button"
						className="rail-find"
						aria-label="Go to anything"
						disabled={!canNavigate}
						onClick={find}
					>
						<Icon name="search" />
						Go to anything <kbd>Ctrl K</kbd>
					</button>
				}
				sections={[
					{
						name: "Spaces",
						count: scopes.length,
						items: spaceRows(
							scopes,
							scope.id,
							(id) => workspace.switchSpace(id),
							(id) =>
								edit(workspace.spaces.find((s) => s.choice.id === id)?.choice),
							!!rail.folded?.includes(0) || !!rail.full,
							!canNavigate,
							!canManage,
						),
					},
					{
						name: "Conversations",
						count: data.count,
						items: data.count ? (
							<ConversationRail
								selected={selectedChat}
								key={scope.id}
								workspace={workspace}
								scope={scope}
								data={data}
								now={now}
							/>
						) : null,
					},
					{
						name: "Nodes",
						count: scope.tree.length,
						action: (
							<button
								type="button"
								id="new-page"
								aria-label="New node"
								title="New node"
								disabled={!canManage}
								onClick={() => workspace.create(null)}
							>
								<Icon name="plus" />
							</button>
						),
						items: (
							<NodeTree
								key={scope.id}
								menuRef={menu}
								workspace={workspace}
								alerts={alerts}
							/>
						),
					},
					{
						name: "Recent nodes",
						count: recent.length,
						items: recent.length ? (
							<RecentNodes
								key={scope.id}
								workspace={workspace}
								pages={recent}
								now={now}
							/>
						) : null,
					},
					{
						name: "Workspaces",
						count: roots.filter(openFolder).length,
						lazy: true,
						items: <FolderList workspace={workspace} roots={roots} />,
					},
				]}
			>
				{children}
			</Rail>
		</>
	);
}
