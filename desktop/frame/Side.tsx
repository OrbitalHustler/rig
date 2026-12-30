import { type ReactNode, useState } from "react";
import { Badge } from "../dashboard/Badge";
import { attention, groups, reasonText, teamView } from "../dashboard/groups";
import { age, full, TeamGuides } from "../dashboard/TeamCard";
import { useSeconds } from "../date";
import { FolderList, folders, openFolder } from "../folders";
import { Icon } from "../icon";
import { Marks } from "../marks";
import { NodeTree, type ShowMenu } from "../node-tree";
import { RecentNodes } from "../tab-bar";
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
	const [expanded, expand] = useState(new Set<string>());
	const teams = groups(workspace.dashboard?.rows ?? []).flatMap((s) =>
		s.groups.flatMap((g) => g.teams),
	);
	const needs = teams
		.flatMap((t) => t.lines)
		.map((l) => l.row)
		.filter(attention);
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
						count: teams.length,
						items: teams.length
							? teams.flatMap(({ root, lines }) => {
									const closed = !expanded.has(root.id);
									const selected = lines.find(
										(l) =>
											navigation.middle !== undefined &&
											keys.get(l.row.id) === navigation.middle,
									);
									const { compact, summary } = teamView(
										lines,
										selected?.row.id,
									);
									return (closed ? compact : lines).map(
										({ row, ancestors, depth }) => {
											const parent = !depth && compact.length < lines.length;
											const key = keys.get(row.id);
											return (
												<div
													className="rail-chat"
													key={row.id}
													style={
														{
															"--depth": Math.min(depth, 5),
														} as React.CSSProperties
													}
												>
													<TeamGuides ancestors={ancestors} />
													{parent && (
														<button
															type="button"
															className="team-fold"
															aria-expanded={!closed}
															aria-label={`${closed ? "Show" : "Hide"} workers of ${row.name} #${row.id}`}
															onClick={() => {
																const next = new Set(expanded);
																if (closed) next.add(row.id);
																else next.delete(row.id);
																expand(next);
															}}
														>
															<Icon name="chevron" />
														</button>
													)}
													<button
														type="button"
														className="rail-row"
														disabled={
															!canNavigate ||
															(!key && row.reason !== "Launch unconfirmed")
														}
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
															key
																? workspace.middle(key, e.ctrlKey || e.metaKey)
																: workspace.panel(null)
														}
														onAuxClick={(e) => {
															if (key && e.button === 1)
																workspace.middle(key, true);
														}}
													>
														<Badge row={row} />
														<span>
															{row.name}
															{parent && closed && (
																<small className="team-total">{summary}</small>
															)}
														</span>
														{row.reason === "Starting" ? (
															<small>Starting</small>
														) : (
															row.since !== null && (
																<small>{age(now, row.since)}</small>
															)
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
										},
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
