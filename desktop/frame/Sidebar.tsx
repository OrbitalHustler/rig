import { type CSSProperties, type ReactNode, useState } from "react";
import { chat, key } from "../beside/related";
import { now } from "../conversation/examples";
import { Badge } from "../dashboard/Badge";
import type { Target } from "../dashboard/contract";
import { attention } from "../dashboard/groups";
import { reasonText } from "../dashboard/TeamCard";
import { Icon } from "../icon";
import { page } from "../nodes/inside";
import type { Action, Layout } from "./navigation";
import { Rail, type Sizing } from "./Rail";
import { lists, type Space } from "./spaces";

function showCurrent(item: HTMLButtonElement | null) {
	item?.scrollIntoView({ block: "nearest" });
}
export function Sidebar({
	spaces,
	current,
	send,
	resize,
	controls,
	edit,
}: {
	spaces: Space[];
	current: Layout["current"];
	send: (a: Action) => void;
	controls: ReactNode;
	edit: (id?: string) => void;
	resize: (px?: number) => void;
}) {
	const [settings] = useState<Sizing>({ folded: [3] });
	const { folded = [], full } = settings;
	const scope = spaces.find((s) => s.id === current.space) ?? spaces[0];
	const { chats, nodes, trail } = lists(scope, spaces[0], current.middle);
	const active = current.middle && key(current.middle);
	const near = current.right && key(current.right.target);
	const shut = (i: number) =>
		full === undefined ? folded.includes(i) : i !== full;
	function reveal(el: HTMLButtonElement) {
		const label = el.querySelector<HTMLElement>(".rail-name");
		if (!label) return;
		const box = label.getBoundingClientRect();
		el.toggleAttribute("data-clipped", label.scrollWidth > label.clientWidth);
		el.style.setProperty("--x", `${box.left}px`);
		el.style.setProperty("--y", `${box.top}px`);
	}
	function item(
		target: Target,
		depth: number,
		ancestor: boolean,
		icon: ReactNode,
		tip: string,
		end?: ReactNode,
	) {
		const k = key(target);
		return (
			<button
				key={k}
				type="button"
				className="rail-row"
				aria-label={target.name}
				aria-current={active === k}
				ref={
					active === k && !shut(target.kind === "node" ? 2 : 1)
						? showCurrent
						: undefined
				}
				data-near={near === k}
				data-trail={ancestor}
				title={tip}
				onMouseEnter={(e) => reveal(e.currentTarget)}
				onFocus={(e) => reveal(e.currentTarget)}
				data-child={depth > 0}
				style={{ "--indent": `${9 + depth * 12}px` } as CSSProperties}
				onClick={(e) =>
					send({
						type: "open",
						target,
						mode: e.ctrlKey || e.metaKey ? "background" : undefined,
					})
				}
				onAuxClick={(e) => {
					if (e.button === 1)
						send({ type: "open", target, mode: "background" });
				}}
			>
				{icon}
				<span className="rail-name" data-name={target.name}>
					{target.name}
				</span>
				{end}
			</button>
		);
	}
	const sections = [
		[
			"Spaces",
			spaces.map((s) => (
				<div key={s.id} className="rail-space">
					<button
						key={s.id}
						type="button"
						className="rail-row"
						aria-current={s === scope}
						ref={s === scope && !shut(0) ? showCurrent : undefined}
						aria-label={s.name}
						title={`${s.name} · ${s.needs} need you · ${s.busy} working`}
						onClick={() => send({ type: "space", space: s.id })}
					>
						<span>{s.name}</span>
						<strong>{Array.from(s.name).slice(0, 2).join("")}</strong>
						{s.needs > 0 && <em>● {s.needs}</em>}
						{s.busy > 0 && <small>{s.busy}</small>}
					</button>
					{s.id !== "All" && (
						<button
							type="button"
							aria-label={`Edit ${s.name}`}
							onClick={() => edit(s.id)}
						>
							···
						</button>
					)}
				</div>
			)),
		],
		[
			"Conversations",
			chats.map(({ row, depth }) =>
				item(
					chat(row),
					depth,
					trail.includes(row.id),
					<Badge row={row} />,
					`${row.name} · ${reasonText(row)}`,
					attention(row) ? (
						<em>●</em>
					) : row.since !== null && row.since <= now - 60 && depth < 5 ? (
						<small>{Math.floor((now - row.since) / 60)}m</small>
					) : null,
				),
			),
		],
		[
			"Nodes",
			nodes.map(({ item: n, depth, alert, ancestor }) =>
				item(
					page(n),
					depth,
					ancestor,
					<Icon name="page" />,
					n.name,
					alert ? <em>●</em> : null,
				),
			),
		],
		["Workspaces", []],
	] as const;
	return (
		<Rail
			settings={settings}
			sections={sections.map(([name, items]) => ({
				name,
				items: items.length ? items : null,
				count: items.length,
			}))}
			controls={controls}
			resize={resize}
			add={
				<button
					type="button"
					className="rail-add"
					aria-label="New space"
					title="New space"
					onClick={() => edit()}
				>
					<Icon name="plus" />
					<span>New space</span>
				</button>
			}
		/>
	);
}
