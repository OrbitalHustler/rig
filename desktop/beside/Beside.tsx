import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { peopleLinks, type ReaderProps } from "../conversation/contract";
import { age, WaitingFor } from "../conversation/Message";
import { Badge } from "../dashboard/Badge";
import type { Conversation, Navigate, Target } from "../dashboard/contract";
import { attention } from "../dashboard/groups";
import { excerpt, Open, reasonText } from "../dashboard/TeamCard";
import { Icon } from "../icon";
import { Permission } from "../writing/Composer";
import type { Writing } from "../writing/contract";
import {
	alerts,
	type Card,
	chat,
	contains,
	key,
	priority,
	related,
} from "./related";
import "./beside.css";

type Props = {
	middle: Conversation;
	rows: Conversation[];
	now: number;
	cwd?: string;
	navigate: Navigate;
	render: (target: Target, open: Navigate) => ReactNode;
	writing: (id: string) => Writing | undefined;
};

function Name({
	row,
	open,
	now,
}: {
	row: Conversation;
	open: Navigate;
	now: number;
}) {
	return (
		<>
			<Open target={chat(row)} open={open}>
				<Badge row={row} />
				<b>{row.name}</b>
			</Open>
			{row.since !== null && <span>{age(now, row.since * 1000)}</span>}
			{attention(row) && <em>{reasonText(row)}</em>}
		</>
	);
}
function Requests({ row, writing }: { row: Conversation; writing?: Writing }) {
	return writing?.requests.map((request) => (
		<Permission
			key={request.key}
			request={request}
			disabled={row.watch !== "current" || writing.work?.kind === "stopping"}
			act={(action) => writing.act(row.id, action)}
		/>
	));
}

function Summary({
	links,
	card,
	slim,
	open,
	now,
	writing,
}: {
	card: Card;
	slim: boolean;
	open: Navigate;
	links: ReaderProps["links"];
} & Pick<Props, "now" | "writing">) {
	const [all, setAll] = useState(false);
	const [root, ...team] = card.lines;
	if (!root && card.target.kind === "conversation")
		return <span>{card.target.name} · Unavailable</span>;
	if (!root)
		return (
			<div className="side-name">
				<Open target={card.target} open={open}>
					<Icon name="page" />
					{card.target.name}
				</Open>
			</div>
		);
	const near = team.filter((l) => l.depth <= 2).slice(0, 5);
	const shown = all
		? team
		: team.filter((l) => near.includes(l) || attention(l.row));
	const count = team.filter((l) => attention(l.row)).length;
	const row = root.row;
	return (
		<div className="side-summary">
			<div>
				<div className="side-name">
					<Name row={row} open={open} now={now} />
					{count > 0 && (
						<em>
							{count} in its team {count === 1 ? "needs" : "need"} you
						</em>
					)}
				</div>
				{!slim && (
					<>
						<WaitingFor row={row} links={links} open={open} />
						{row.line && <p>{excerpt(row.line)}</p>}
						<Requests row={row} writing={writing(row.id)} />
					</>
				)}
			</div>
			{!slim && team.length > 0 && (
				<div className="side-team">
					{shown.map(({ row, depth }) => {
						const parent = team.find((l) => l.row.id === row.pilot);
						const alone = parent && !shown.includes(parent);
						return (
							<div
								className="side-worker"
								key={row.id}
								style={{
									marginInlineStart: alone ? 0 : Math.min(depth - 1, 3) * 14,
								}}
							>
								<div className="side-name">
									<Name row={row} open={open} now={now} />
									{alone && (
										<>
											for{" "}
											<Open target={chat(parent.row)} open={open}>
												{parent.row.name}
											</Open>
										</>
									)}
								</div>
								<WaitingFor row={row} links={links} open={open} />
								{row.line && <p>{excerpt(row.line)}</p>}
								<Requests row={row} writing={writing(row.id)} />
							</div>
						);
					})}
					{shown.length < team.length && (
						<button type="button" onClick={() => setAll(true)}>
							{team.length - shown.length} more
						</button>
					)}
				</div>
			)}
		</div>
	);
}

export function Beside({
	middle,
	rows,
	now,
	navigate,
	render,
	writing,
	cwd,
}: Props) {
	const [selected, select] = useState<Target>();
	const [extras, remember] = useState<{ target: Target; source: Target }[]>([]);
	const [more, expand] = useState(new Set<string>());
	const side = useRef<HTMLDivElement>(null);
	const center = useRef<HTMLDivElement>(null);
	const groups = related(middle, rows);
	const links = peopleLinks(rows);
	const regular = groups.flatMap((g) => g.cards);
	const extra = extras
		.filter(({ target }) => !regular.some((c) => contains(c, target)))
		.map(({ target, source }) => {
			const row =
				target.kind === "conversation" && rows.find((r) => r.id === target.id);
			return {
				target,
				source,
				lines: row ? [{ row, depth: 0, ancestors: [], paths: [] }] : [],
			};
		});
	if (extra.length)
		groups.unshift({ name: "Also open", limit: 3, cards: extra });
	const activeCard =
		selected &&
		groups.flatMap((g) => g.cards).find((c) => contains(c, selected));
	const main = chat(middle);
	const byId = new Map(rows.map((r) => [r.id, r]));
	const path = [middle];
	while (path[0].pilot) {
		const parent = byId.get(path[0].pilot);
		if (!parent) break;
		path.unshift(parent);
	}
	function light(el: HTMLElement | null) {
		el?.scrollIntoView({ block: "nearest" });
		el?.animate(
			[
				{ boxShadow: "inset 0 0 0 2px #97baff" },
				{ boxShadow: "inset 0 0 0 2px transparent" },
			],
			650,
		);
	}
	function from(source: Target): Navigate {
		return (target, mode) => {
			if (mode) return navigate(target, mode);
			if (key(target) === key(main)) return light(center.current);
			if (selected && key(selected) === key(target))
				return light(
					side.current?.querySelector("[data-expanded=true]") ?? null,
				);
			remember((old) =>
				old.some((x) => key(x.target) === key(target))
					? old
					: [{ target, source }, ...old],
			);
			select(target);
		};
	}
	useLayoutEffect(() => {
		if (!selected) return;
		const active = side.current?.querySelector<HTMLElement>(
			"[data-expanded=true]",
		);
		active?.scrollIntoView({ block: "nearest" });
		active
			?.querySelector('[aria-current="true"]')
			?.scrollIntoView({ block: "nearest" });
	}, [selected]);
	function close(target?: Target) {
		const remove = (t: Target) => !target || key(target) === key(t);
		if (
			selected &&
			extra.some((c) => contains(c, selected) && remove(c.target))
		)
			select(undefined);
		remember((old) => old.filter((x) => !remove(x.target)));
	}
	const open = from(main);
	return (
		<div className="pair">
			<nav aria-label="Path" title={path.map((r) => r.name).join(" / ")}>
				{(path.length > 3 ? [path[0], middle] : path).map((row, i) => (
					<button
						type="button"
						key={row.id}
						onClick={() => navigate(chat(row), "middle")}
					>
						{i > 0 ? (path.length > 3 ? " / … / " : " / ") : ""}
						{row.name}
					</button>
				))}
				{cwd && <span title={cwd}>{cwd}</span>}
			</nav>
			<div ref={center} className="side-middle">
				{render(main, open)}
			</div>
			<div ref={side} className="side-list">
				{groups.map((group) => {
					const visible = group.cards.filter(
						(card, i) =>
							i < group.limit ||
							more.has(group.name) ||
							alerts(card).length ||
							(selected && contains(card, selected)),
					);
					return (
						<section key={group.name} aria-label={group.name}>
							<h2>
								{group.name} <span>{group.cards.length}</span>
								{group.name === "Also open" && (
									<button type="button" onClick={() => close()}>
										Close all
									</button>
								)}
							</h2>
							{visible.map((card) => {
								const active = card === activeCard ? selected : undefined;
								return (
									<article
										key={key(card.target)}
										data-expanded={!!active}
										data-urgency={priority(card)}
										aria-label={card.target.name}
									>
										{active ? (
											<>
												<div className="side-tools">
													<button
														type="button"
														onClick={() => select(undefined)}
													>
														<Icon name="chevron" />
														Fold
													</button>
													<button
														type="button"
														onClick={() => navigate(active, "middle")}
													>
														Open
													</button>
												</div>
												<div className="side-inside">
													{card.lines.length > 1 && (
														<fieldset className="side-tree" aria-label="Team">
															{card.lines.map(({ row, depth }) => (
																<div
																	key={row.id}
																	aria-current={row.id === active.id}
																	style={{
																		paddingInlineStart:
																			6 + Math.min(depth, 5) * 12,
																	}}
																>
																	<Name row={row} open={open} now={now} />
																</div>
															))}
														</fieldset>
													)}
													<div key={key(active)} className="side-reader">
														{render(active, from(active))}
													</div>
												</div>
											</>
										) : (
											<Summary
												links={links}
												card={card}
												slim={
													!!activeCard ||
													!!card.source ||
													card !== regular.find((c) => contains(c, card.target))
												}
												open={open}
												now={now}
												writing={writing}
											/>
										)}
										{card.source && (
											<div className="side-source">
												from{" "}
												<Open target={card.source} open={open}>
													{card.source.name}
												</Open>
												<button
													type="button"
													aria-label={`Close ${card.target.name}`}
													onClick={() => close(card.target)}
												>
													<Icon name="close" />
												</button>
											</div>
										)}
									</article>
								);
							})}
							{visible.length < group.cards.length && (
								<button
									className="side-more"
									type="button"
									onClick={() => expand(new Set(more).add(group.name))}
								>
									{group.cards.length - visible.length} more
								</button>
							)}
						</section>
					);
				})}
			</div>
		</div>
	);
}
