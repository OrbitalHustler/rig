import { type ReactNode, useEffect, useState } from "react";
import { Badge } from "../dashboard/Badge";
import { attention, groups, reasonText } from "../dashboard/groups";
import { age, full } from "../dashboard/TeamCard";
import { Icon } from "../icon";
import { Marks } from "../marks";
import { NodeTree, type ShowMenu } from "../node-tree";
import type { Workspace } from "../workspace";
import { Editor } from "./Panels";
import { Rail } from "./Rail";
import { spaceRows } from "./SpaceRows";
import { type Choice, choice } from "./spaces";

export function Side({
	workspace,
	menu,
	children,
	find,
}: {
	workspace: Workspace;
	menu: React.RefObject<ShowMenu | null>;
	children: ReactNode;
	find: () => void;
}) {
	const { navigation, canNavigate, canManage, scopes } = workspace;
	const [now, tick] = useState(() => Date.now() / 1000);
	useEffect(() => {
		const timer = setInterval(() => tick(Date.now() / 1000), 30000);
		return () => clearInterval(timer);
	}, []);
	const [editing, edit] = useState<Choice>();
	const close = () => edit(undefined);
	const scope = scopes[workspace.spaces.indexOf(workspace.current)];
	const rail = navigation.rail;
	const rows = groups(workspace.dashboard?.rows ?? []).flatMap((s) =>
		s.groups.flatMap((g) => g.teams.map((t) => t.root)),
	);
	const needs = rows.filter(attention);
	const alerts = new Set(
		needs.flatMap((r) =>
			r.nodes.flatMap((path) => path.map((n) => Number(n.id))),
		),
	);
	const keys = new Map(
		workspace.conversations
			.filter((r) => r.bound)
			.map((r) => [String(r.number), r.key]),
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
						count: rows.length,
						items: rows.length
							? rows.map((row) => {
									const key = keys.get(row.id);
									return (
										<div className="rail-chat" key={row.id}>
											<button
												type="button"
												className="rail-row"
												disabled={!canNavigate || !key}
												aria-current={
													key !== undefined && navigation.middle === key
												}
												title={[
													`${row.name} #${row.id}`,
													reasonText(row),
													row.since !== null
														? full.format(row.since * 1000)
														: "",
												]
													.filter(Boolean)
													.join("\n")}
												onClick={(e) =>
													key && workspace.middle(key, e.ctrlKey || e.metaKey)
												}
												onAuxClick={(e) => {
													if (key && e.button === 1)
														workspace.middle(key, true);
												}}
											>
												<Badge row={row} />
												<span>{row.name}</span>
												{row.since !== null && (
													<small>{age(now, row.since)}</small>
												)}
											</button>
											<Marks
												target={{
													kind: "conversation",
													id: row.id,
													name: row.name,
												}}
											/>
										</div>
									);
								})
							: null,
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
				]}
			>
				{children}
			</Rail>
		</>
	);
}
