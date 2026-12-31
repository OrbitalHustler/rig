import { type ReactNode, useLayoutEffect, useState } from "react";
import { Completion } from "../dashboard/Completion";
import { age, full } from "../dashboard/TeamCard";
import { Icon } from "../icon";
import { Marks } from "../marks";
import type { Workspace } from "../workspace";
import type { Branch, Chat, conversationList } from "./conversationList";
import { Older } from "./Older";
import type { Membership } from "./spaces";
import "./conversation-rail.css";

function reveal(el: HTMLButtonElement | null) {
	el?.scrollIntoView({ block: "nearest" });
}
const paths = {
	"Needs you": "M21 11a9 9 0 0 1-9 9H4l1.5-4A9 9 0 1 1 21 11Z M12 7v5m0 3v.2",
	Interrupted: "M8 3h8l5 5v8l-5 5H8l-5-5V8z M10 9v6m4-6v6",
	Working: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M10 8l6 4-6 4z",
	Done: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M7 12l3 3 7-7",
	Finished: "M20 5v11H9l-5 4V5z M8 10h8",
	Idle: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
	Asleep: "M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z",
};
export function ConversationRail({
	selected,
	workspace,
	scope,
	data,
	now,
}: {
	workspace: Workspace;
	selected?: string;
	scope: Membership;
	data: ReturnType<typeof conversationList>;
	now: number;
}) {
	const { older, needs, other, done, chats, elsewhere, activeCount } = data;
	const [folded, setFolded] = useState(new Set(["Recently done"]));
	const [expanded, setExpanded] = useState(new Set<string>());

	const single = scope.id !== "All" && scope.roots.length === 1;
	function toggle(key: string) {
		const next = new Set(folded);
		if (!next.delete(key)) next.add(key);
		setFolded(next);
	}
	function workers(id: string) {
		const next = new Set(expanded);
		if (!next.delete(id)) next.add(id);
		setExpanded(next);
	}
	function twist(key: string, title: string, label?: ReactNode) {
		return (
			<button
				className="rail-fold"
				type="button"
				aria-label={title}
				aria-expanded={!folded.has(key)}
				onClick={() => toggle(key)}
			>
				<Icon name="chevron" />
				{label}
			</button>
		);
	}
	const current =
		selected && Array.from(chats.values()).find((c) => c.key === selected);
	const owner =
		current &&
		Array.from(chats.values()).find((c) => c.workers.includes(current));
	const ownerId = owner ? owner.id : undefined;
	const focus = current ? owner || current : undefined;
	// Recently done is opened only by its own disclosure, never by selection.
	const area =
		focus &&
		!done.includes(focus) &&
		(needs.includes(focus) ? "Needs you" : "Other conversations");
	const trail = focus?.path.map((n) => n.id).join("/") ?? "";
	useLayoutEffect(() => {
		if (!selected || !area) return;
		setFolded((old) => {
			const next = new Set(old);
			next.delete(area);
			for (const id of trail.split("/")) next.delete(`node${id}`);
			return next.size === old.size ? old : next;
		});
		if (ownerId) setExpanded((old) => new Set(old).add(ownerId));
	}, [area, trail, selected, ownerId]);
	function row(
		c: Chat,
		depth: number,
		branch?: Branch,
		flat = false,
	): ReactNode {
		const { id, name, key, state, at } = c;
		const pilot = c.pilot && chats.get(c.pilot);
		const path = c.path
			.slice(single ? 1 : 0, c.main ? -1 : undefined)
			.map((n) => n.name)
			.join(" / ");
		const context = pilot ? `Worker for ${pilot.name}` : flat ? path : "";
		const show = expanded.has(id);
		const live = c.workers.filter((w) => w.state !== "Finished");
		const disabled =
			!workspace.canNavigate || (!key && c.reason !== "Launch unconfirmed");
		return (
			<div key={`chat${id}`}>
				<div
					className="rail-chat"
					data-main={c.main}
					data-state={state}
					style={{ paddingLeft: Math.min(depth, 4) * 14 }}
				>
					{branch?.children.length ? (
						twist(`node${branch.id}`, `Other conversations on ${name}`)
					) : (
						<i />
					)}
					<button
						type="button"
						className="rail-row"
						ref={key && selected === key ? reveal : undefined}
						disabled={disabled}
						aria-current={!!key && selected === key}
						title={[
							`${name} #${id}`,
							c.main ? "Main conversation" : context,
							c.reason,
							at !== null ? full.format(at * 1000) : "",
						]
							.filter(Boolean)
							.join("\n")}
						onClick={(e) => {
							if (!key) workspace.panel(null);
							else if (e.ctrlKey || e.metaKey) workspace.middle(key, true);
							else if (e.altKey) workspace.middle(key);
							else workspace.openFromSidebar(key);
						}}
						onAuxClick={(e) => {
							if (e.button === 1 && key) workspace.middle(key, true);
						}}
					>
						<svg role="img" aria-label={state} viewBox="0 0 24 24">
							<path d={paths[state]} />
						</svg>
						<span>
							<bdi>{name}</bdi>
							{context && <small>{context}</small>}
						</span>
						{c.reason === "Starting" ? (
							<small>Starting</small>
						) : (
							at !== null && <small>{age(now, at)}</small>
						)}
					</button>
					{!!c.workers.length && (
						<button
							type="button"
							className="rail-workers"
							onClick={() => workers(id)}
							aria-expanded={show}
							aria-label={`${show ? "Hide" : "Show"} workers of ${name} #${id}`}
							title={`${live.length} active · ${c.workers.length - live.length} finished`}
						>
							{live.length ? `+${live.length}` : `✓ ${c.workers.length}`}
						</button>
					)}
					<span className="rail-tools">
						<Completion compact row={c.row} see={workspace.see} />
						<Marks target={{ kind: "conversation", id, name }} />
					</span>
				</div>
				{show && c.workers.map((w) => row(w, depth + 1))}
			</div>
		);
	}
	function tree(entries: (Branch | Chat)[], depth: number, allowFold = true) {
		const visible: ReactNode[] = [],
			hidden: ReactNode[] = [];
		let count = 0;
		for (const entry of entries) {
			const size = older.get(entry);
			const selectedBranch =
				"state" in entry
					? entry === focus
					: focus?.path.some((n) => n.id === entry.id);
			const root =
				"children" in entry &&
				single &&
				scope.roots[0] === entry.id &&
				!entry.main;
			const fold = allowFold && size && !selectedBranch && !root;
			if (fold) {
				count += size;
				hidden.push(item(entry, 0, false));
			} else visible.push(item(entry, depth, allowFold));
		}
		return (
			<>
				{visible}
				{count > 0 && (
					<Older depth={depth} count={count}>
						{hidden}
					</Older>
				)}
			</>
		);
	}
	function item(
		b: Branch | Chat,
		depth: number,
		allowFold: boolean,
	): ReactNode {
		if ("state" in b) return row(b, depth);
		const omit = single && scope.roots[0] === b.id && !b.main;
		const main = elsewhere.get(b.id);
		const key = `node${b.id}`;
		return (
			<div key={key}>
				{b.main
					? row(b.main, depth, b)
					: !omit && (
							<div
								className="rail-branch"
								style={{ paddingLeft: Math.min(depth, 4) * 14 }}
							>
								{twist(key, b.name, <span>{b.name}</span>)}
								{main && (
									<button
										type="button"
										disabled={!workspace.canNavigate || !main.key}
										title={`Open main conversation #${main.id}`}
										onClick={() => main.key && workspace.middle(main.key)}
									>
										{main.state} ↗
									</button>
								)}
							</div>
						)}
				{(omit || !folded.has(key)) &&
					tree(b.children, omit ? depth : depth + 1, allowFold)}
			</div>
		);
	}
	function section(
		name: string,
		entries: (Branch | Chat)[],
		count = entries.length,
	) {
		if (!count) return null;
		return (
			<div className="rail-section" key={name}>
				{twist(
					name,
					name,
					<>
						<span>{name}</span>
						<small>{count}</small>
						{entries === done && <small>Last 10</small>}
					</>,
				)}
				{!folded.has(name) && (
					<div className="rail-entries">
						{entries === other
							? tree(entries, 0)
							: entries.map((c) => "state" in c && row(c, 0, undefined, true))}
					</div>
				)}
			</div>
		);
	}
	return (
		<div className="conversation-rail">
			{section("Needs you", needs)}
			{section("Other conversations", other, activeCount)}
			{section("Recently done", done)}
		</div>
	);
}
