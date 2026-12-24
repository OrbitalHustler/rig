import { type ReactNode, useEffect, useState } from "react";
import { Badge } from "../dashboard/Badge";
import { attention, groups, reasonText } from "../dashboard/groups";
import { age, full } from "../dashboard/TeamCard";
import { Icon } from "../icon";
import { NodeTree, type ShowMenu } from "../node-tree";
import type { Workspace } from "../workspace";
import { Rail } from "./Rail";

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
	const { navigation, canNavigate, canManage, see } = workspace;
	const [now, tick] = useState(() => Date.now() / 1000);
	useEffect(() => {
		const timer = setInterval(() => tick(Date.now() / 1000), 30000);
		return () => clearInterval(timer);
	}, []);
	const rows = groups(see.snapshot?.rows ?? []).flatMap((s) =>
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
		<Rail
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
					aria-label="Quick open"
					disabled={!canNavigate}
					onClick={find}
				>
					<Icon name="search" />
					Find a node <kbd>Ctrl K</kbd>
				</button>
			}
			sections={[
				{
					name: "Conversations",
					count: rows.length,
					items: rows.length
						? rows.map((row) => {
								const key = keys.get(row.id);
								return (
									<button
										key={row.id}
										type="button"
										className="rail-row"
										disabled={!canNavigate || !key}
										aria-current={
											key !== undefined && navigation.middle === key
										}
										title={[
											`${row.name} #${row.id}`,
											reasonText(row),
											row.since !== null ? full.format(row.since * 1000) : "",
										]
											.filter(Boolean)
											.join("\n")}
										onClick={(e) =>
											key && workspace.middle(key, e.ctrlKey || e.metaKey)
										}
										onAuxClick={(e) => {
											if (key && e.button === 1) workspace.middle(key, true);
										}}
									>
										<Badge row={row} />
										<span>{row.name}</span>
										{row.since !== null && <small>{age(now, row.since)}</small>}
										{attention(row) && <em>●</em>}
									</button>
								);
							})
						: null,
				},
				{
					name: "Nodes",
					count: workspace.pages.length,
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
						<NodeTree menuRef={menu} workspace={workspace} alerts={alerts} />
					),
				},
			]}
		>
			{children}
		</Rail>
	);
}
