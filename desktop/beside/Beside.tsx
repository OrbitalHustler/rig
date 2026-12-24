import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { peopleLinks, type ReaderProps } from "../conversation/contract";
import { age } from "../conversation/Message";
import { Badge } from "../dashboard/Badge";
import type { Conversation, Navigate, Target } from "../dashboard/contract";
import { attention } from "../dashboard/groups";
import { excerpt, Open, reasonText, WaitingFor } from "../dashboard/TeamCard";
import { Icon } from "../icon";
import { Marks } from "../marks";
import { inside, type NodeMiddle, page } from "../nodes/inside";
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

export type Selection = { target: Target; group?: string; root?: string };
type Props = {
	right?: { selection?: Selection; select: (value?: Selection) => void };
	middle: Conversation | NodeMiddle;
	rows: Conversation[];
	now: number;
	cwd?: string;
	navigate: (
		target: Target,
		mode?: "middle" | "background",
		replace?: boolean,
	) => void;
	render: (target: Target, open: Navigate, middle?: boolean) => ReactNode;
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

function toMiddle(open: Navigate, target: Target) {
	return {
		onClick: (e: React.MouseEvent) =>
			open(target, e.ctrlKey || e.metaKey ? "background" : "middle"),
		onAuxClick: (e: React.MouseEvent) => {
			if (e.button === 1) open(target, "background");
		},
	};
}
function Head({
	card,
	active,
	open,
	toggle,
	now,
}: {
	card: Card;
	active?: Target;
	open: Navigate;
	toggle: () => void;
	now: number;
}) {
	const target = active ?? card.target;

	const row = card.lines[0]?.row;
	const count = alerts(card).filter((l) => l.row !== row).length;
	return (
		<div className="side-head">
			<button
				type="button"
				className="side-name"
				aria-label={card.target.name}
				aria-expanded={!!active}
				onAuxClick={(e) => {
					if (e.button === 1) open(target, "background");
				}}
				onClick={(e) => {
					if (e.metaKey || e.ctrlKey) return open(target, "background");
					if (e.altKey) return open(target, "middle");

					const head = e.currentTarget;
					const top = head.getBoundingClientRect().top;
					flushSync(toggle);
					head
						.closest(".side-list")
						?.scrollBy(0, head.getBoundingClientRect().top - top);
				}}
			>
				{row ? (
					<Badge row={row} />
				) : target.kind === "node" ? (
					<Icon name="page" />
				) : null}
				<b>{row?.name ?? card.target.name}</b>
				{row && row.since !== null && <span>{age(now, row.since * 1000)}</span>}
				{row && attention(row) && <em>{reasonText(row)}</em>}
				{!row && target.kind === "conversation" && "Unavailable"}
				{count > 0 && (
					<em>
						{count} in its team {count === 1 ? "needs" : "need"} you
					</em>
				)}
				<Icon name="chevron" />
			</button>
			<Marks target={target} where="card" />
			<button
				type="button"
				className="side-promote"
				title={`Open ${target.name}`}
				aria-label={`Open ${target.name} in middle`}
				{...toMiddle(open, target)}
			>
				<svg viewBox="0 0 12 12" aria-hidden="true">
					<path d="M3.5 8.5l5-5M4.5 3.5h4v4" />
				</svg>
			</button>
		</div>
	);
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
	if (!root || slim) return null;
	const near = team.filter((l) => l.depth <= 2).slice(0, 5);
	const shown = all
		? team
		: team.filter((l) => near.includes(l) || attention(l.row));

	const row = root.row;
	return (
		<div className="side-summary">
			<div>
				<WaitingFor row={row} links={links} open={open} />
				{row.line && <p>{excerpt(row.line)}</p>}
				<Requests row={row} writing={writing(row.id)} />
			</div>
			{team.length > 0 && (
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
	right,
	middle,
	rows,
	now,
	navigate,
	render,
	writing,
	cwd,
}: Props) {
	const [local, setLocal] = useState<Selection>();
	const { selection, select } = right ?? { selection: local, select: setLocal };
	const selected = selection?.target;
	const first = useRef<{ target: Target; before?: Selection } | undefined>(
		undefined,
	);
	const [extras, remember] = useState<{ target: Target; source: Target }[]>([]);
	const [more, expand] = useState(new Set<string>());
	const side = useRef<HTMLDivElement>(null);
	const positions = useRef(new Map<string, number>());
	const center = useRef<HTMLDivElement>(null);
	const [query, search] = useState("");
	const node = "node" in middle ? middle : undefined;
	const groups =
		"node" in middle ? inside(middle, rows, now) : related(middle, rows);
	const links = peopleLinks(rows);
	const regular = groups.flatMap((g) => g.cards);
	const others =
		selected &&
		!regular.some((c) => contains(c, selected)) &&
		!extras.some((e) => key(e.target) === key(selected))
			? [
					{
						target: selected,
						source: "node" in middle ? page(middle.node) : chat(middle),
					},
					...extras,
				]
			: extras;
	const extra = others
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
		(groups
			.find((g) => g.name === selection?.group)
			?.cards.find(
				(c) => key(c.target) === selection?.root && contains(c, selected),
			) ??
			groups.flatMap((g) => g.cards).find((c) => contains(c, selected)));
	const main = "node" in middle ? page(middle.node) : chat(middle);
	const path: Target[] = node ? node.path.map(page) : [];
	path.push(main);
	if (!node) {
		const byId = new Map(rows.map((r) => [r.id, r]));
		let row = byId.get(main.id);
		while (row?.pilot) {
			row = byId.get(row.pilot);
			if (row) path.unshift(chat(row));
		}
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
	function promote(target: Target, replace = false) {
		const before = side.current?.getBoundingClientRect();
		flushSync(() => navigate(target, "middle", replace));
		const next = document.querySelector<HTMLElement>(
			".pair:not([hidden] *) .side-middle",
		);
		if (
			before &&
			next &&
			!matchMedia("(prefers-reduced-motion: reduce)").matches
		) {
			const dx = before.left - next.getBoundingClientRect().left;
			next.animate(
				[{ transform: `translateX(${dx}px)` }, { transform: "none" }],
				{ duration: 230, easing: "ease-out" },
			);
		}
	}
	function from(source: Target, group?: string, card?: Card): Navigate {
		return (target, mode) => {
			if (mode === "background") return navigate(target, mode);
			if (mode === "middle") return promote(target);
			first.current = { target, before: selection };
			if (key(target) === key(main)) return light(center.current);
			if (
				selected &&
				key(selected) === key(target) &&
				(!card || card === activeCard)
			)
				return light(
					side.current?.querySelector("[data-expanded=true]") ?? null,
				);
			remember((old) =>
				old.some((x) => key(x.target) === key(target))
					? old
					: [{ target, source }, ...old],
			);
			if (
				groups.some(
					(g) => g.form === "older" && g.cards.some((c) => contains(c, target)),
				)
			) {
				if (!target.name.toLowerCase().includes(query.trim().toLowerCase()))
					search("");
				expand(new Set(more).add("Older"));
			}
			select(
				card && contains(card, target)
					? { target, group, root: key(card.target) }
					: { target },
			);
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
		const saved = positions.current.get(key(selected));
		const log = active?.querySelector<HTMLElement>(".read-log,.node-copy");
		if (saved !== undefined && log) log.scrollTop = saved;
		const mark = (
			container: HTMLElement | null | undefined,
			target: Pick<Target, "kind" | "id">,
		) => {
			const links = Array.from(container?.querySelectorAll("a") ?? []).filter(
				(a) => a.hash === `#${target.kind}/${encodeURIComponent(target.id)}`,
			);
			for (const link of links) link.setAttribute("data-paired", "");
			if (container?.querySelector(".node-copy"))
				links[0]?.scrollIntoView({ block: "nearest" });
			return links;
		};
		const marked = [
			...mark(center.current, selected),
			...mark(active, { id: main.id, kind: main.kind }),
		];
		return () => {
			for (const a of marked) a.removeAttribute("data-paired");
		};
	}, [selected, main.id, main.kind]);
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
		<div
			className="pair"
			onClickCapture={(e) => {
				// Folding can move another head under the second click at either scroll limit.
				const press = first.current;
				first.current = undefined;
				if (e.detail === 2 && press && !e.ctrlKey && !e.metaKey && !e.altKey) {
					e.preventDefault();
					e.stopPropagation();
					promote(press.target, press.before !== selection);
				}
			}}
		>
			<nav aria-label="Path" title={path.map((r) => r.name).join(" / ")}>
				{node && (
					<button type="button" onClick={node.index}>
						Nodes /{" "}
					</button>
				)}
				{(path.length > 3 ? [path[0], main] : path).map((row, i) => (
					<button type="button" key={row.id} {...toMiddle(navigate, row)}>
						{i > 0 ? (path.length > 3 ? " / … / " : " / ") : ""}
						{row.name}
					</button>
				))}
				{cwd && <span title={cwd}>{cwd}</span>}
			</nav>
			<div ref={center} className="side-middle">
				{render(main, open, true)}
			</div>
			<div ref={side} className="side-list">
				{groups.map((group) => {
					const older = group.form === "older";
					const expanded = more.has(group.name);
					const matching = older
						? group.cards.filter((c) =>
								c.target.name
									.toLowerCase()
									.includes(query.trim().toLowerCase()),
							)
						: group.cards;
					const visible = matching.filter(
						(card, i) =>
							(!older && i < group.limit) ||
							more.has(group.name) ||
							alerts(card).length ||
							(selected && contains(card, selected)),
					);
					const active = activeCard && group.cards.includes(activeCard);
					if (older && !expanded && !active)
						return (
							<button
								key={group.name}
								className="side-older"
								type="button"
								aria-expanded={false}
								onClick={() => expand(new Set(more).add(group.name))}
							>
								Older · {group.cards.length}{" "}
								{group.cards.length === 1 ? "conversation" : "conversations"}
							</button>
						);
					return (
						<section
							key={group.name}
							data-form={group.form}
							aria-label={group.name}
						>
							<h2>
								{group.name} <span>{group.cards.length}</span>
								{older && (
									<button
										type="button"
										onClick={() => {
											if (active) select(undefined);
											search("");
											const next = new Set(more);
											next.delete(group.name);
											expand(next);
										}}
									>
										Hide older
									</button>
								)}
								{group.name === "Also open" && (
									<button type="button" onClick={() => close()}>
										Close all
									</button>
								)}
							</h2>
							{older && (
								<>
									<input
										className="side-search"
										type="search"
										placeholder="Search older conversations"
										aria-label="Search older conversations"
										value={query}
										onChange={(e) => {
											search(e.target.value);
											if (active) select(undefined);
											expand(new Set(more).add(group.name));
										}}
									/>
									{matching.length === 0 && <p>No conversations found</p>}
								</>
							)}
							{visible.map((card) => {
								const here = from(main, group.name, card);
								const active = card === activeCard ? selected : undefined;
								return (
									<article
										key={key(card.target)}
										data-expanded={!!active}
										data-urgency={priority(card)}
										data-alert={alerts(card).length > 0}
										aria-label={card.target.name}
									>
										<Head
											card={card}
											active={active}
											open={here}
											toggle={() => {
												first.current = {
													target: active ?? card.target,
													before: selection,
												};
												if (active) select(undefined);
												else here(card.target);
											}}
											now={now}
										/>
										{active ? (
											<div className="side-inside">
												{card.lines.length > 1 && (
													<fieldset className="side-tree" aria-label="Team">
														{card.lines.map(({ row, depth }) => (
															<div
																key={row.id}
																className={depth ? "side-worker" : undefined}
																aria-current={row.id === active.id}
																style={{
																	marginInlineStart:
																		6 + Math.min(depth, 5) * 12,
																}}
															>
																<Name row={row} open={here} now={now} />
															</div>
														))}
													</fieldset>
												)}
												<div
													key={key(active)}
													className="side-reader"
													onScrollCapture={(e) => {
														const el = e.target;
														if (
															el instanceof HTMLElement &&
															el.matches(".read-log,.node-copy")
														)
															positions.current.set(key(active), el.scrollTop);
													}}
												>
													{render(active, from(active, group.name, card))}
												</div>
											</div>
										) : (
											<Summary
												links={links}
												card={card}
												slim={
													!!group.form ||
													!!activeCard ||
													!!card.source ||
													card !== regular.find((c) => contains(c, card.target))
												}
												open={here}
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
							{visible.length < matching.length && (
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
