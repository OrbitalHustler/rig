import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { chat, key } from "../beside/related";
import { Badge } from "../dashboard/Badge";
import type { Navigate, Target } from "../dashboard/contract";
import { Finder } from "../finder";
import { Icon } from "../icon";
import { page } from "../nodes/inside";
import { type Launch, Starter } from "../nodes/NodePage";
import { type Choice, type Membership, membership, type Space } from "./spaces";

function Panel({
	cancel,
	title,
	close,
	children,
}: {
	title: string;
	close: () => void;
	children: ReactNode;
	cancel?: () => void;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		el?.showModal();
		el?.querySelector("textarea")?.focus();
		return () => el?.close();
	}, []);
	return (
		<dialog
			ref={ref}
			className="frame-panel"
			aria-label={title}
			onCancel={(e) => {
				e.preventDefault();
				(cancel ?? close)();
			}}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			<div>{children}</div>
		</dialog>
	);
}

type Hit = {
	id: string;
	group: string;
	name: string;
	about: string;
	icon: ReactNode;
	target?: Target;
	heading?: string;
	needs?: number;
	number?: string;
};
function matches(items: readonly Hit[], q: string) {
	const words = q.split(/\s+/);
	const digits = /^#?(\d+)$/.exec(q)?.[1];
	function rank(h: Hit) {
		if (!q) return h.target ? Infinity : h.needs ? 0 : 1;
		const id = h.number;
		if (digits && id === digits) return 0;
		if (digits && id && h.target?.kind === "node") {
			if (id.startsWith(digits)) return 1;
			if (id.endsWith(digits)) return 2;
			if (id.includes(digits)) return 3;
		}
		const name = h.name.toLowerCase();
		if (!words.every((w) => name.includes(w))) return Infinity;
		return h.target && name.startsWith(q) ? 4 : 5;
	}
	const found = items
		.map((hit) => ({ hit, rank: rank(hit) }))
		.filter((x) => Number.isFinite(x.rank));
	const groups = Array.from(Map.groupBy(found, (x) => x.hit.group).values());
	for (const group of groups) group.sort((a, b) => a.rank - b.rank);
	// A number can put an exact node before a conversation that mentions it.
	if (digits) groups.sort((a, b) => a[0].rank - b[0].rank);
	return groups.flatMap((group) =>
		group.map(({ hit }, i) => ({ ...hit, heading: i ? undefined : hit.group })),
	);
}
export function Jump({
	list,
	current,
	open,
	go,
	close,
}: {
	list: Membership[];
	current: string;
	open: Navigate;
	go: (id: string) => void;
	close: () => void;
}) {
	const all = list[0];
	const items: Hit[] = [
		...list.map((s) => ({
			id: s.id,
			group: "Spaces",
			name: s.name,
			about: s.id === current ? "You are here" : "Space",
			icon: Array.from(s.name).slice(0, 2).join(""),
			needs: s.needs,
		})),
		...all.rows.map((r) => ({
			id: key(chat(r)),
			number: r.number === undefined ? r.id : r.number?.toString(),
			group: "Conversations",
			target: chat(r),
			name: r.name,
			about:
				r.bound === false
					? "Check launch"
					: r.agent === "claude"
						? "Open in Herdr ↗"
						: r.nodes[0]?.map((n) => n.name).join(" / ") || "On no node",
			icon: <Badge row={{ ...r, id: r.number?.toString() ?? r.id }} />,
		})),
		...all.tree.map((n) => ({
			id: key(page(n)),
			number: n.id,
			group: "Nodes",
			target: page(n),
			name: n.name,
			about:
				all
					.path(n.id)
					.slice(0, -1)
					.map((n) => n.name)
					.join(" / ") || "Node",
			icon: <Icon name="page" />,
		})),
	];
	return (
		<Finder
			title="Go to anything"
			search="Go to a space, conversation, node or #ID"
			empty="Nothing is called that."
			items={items}
			getMatches={matches}
			close={close}
			choose={(h) => (h.target ? open(h.target) : go(h.id))}
			background={(h) => {
				if (h.target) open(h.target, "background");
			}}
			render={(h) => (
				<>
					{h.heading && <strong>{h.heading}</strong>}
					<span className="hit">
						<b>{h.icon}</b>
						<span className="hit-title" title={h.name}>
							{h.name}
						</span>
						<span className="hit-path" title={h.about}>
							{h.about}
						</span>
						{h.number && <small>#{h.number}</small>}
						{!!h.needs && <em>● {h.needs}</em>}
					</span>
				</>
			)}
		/>
	);
}

export function Editor({
	draft,
	disabled,
	all,
	save,
	remove,
	close,
}: {
	draft: Choice;
	disabled?: boolean;
	all: Membership;
	save: (c: Choice) => void;
	remove?: () => void;
	close: () => void;
}) {
	const [pick, set] = useState(draft);
	const [search, filter] = useState("");
	const [confirm, ask] = useState(false);
	const [folded, fold] = useState<string[]>([]);
	const result = membership(all.rows, all.tree, [pick])[0];
	const people = result.rows.filter((r) => r.activity !== "Done");
	const name = useRef<HTMLInputElement>(null);
	const q = search.trim().toLowerCase();
	function line(t: Target, show = false, removable = false) {
		const node = t.kind === "node",
			field = node ? "roots" : "chats",
			picks = pick[field],
			own = node ? picks.includes(t.id) : result.picked.has(t.id),
			via = result.why.get(key(t));
		const parents = node ? Array.from(all.full.ancestors(t.id)) : [];
		if (
			!show &&
			(q
				? !t.name.toLowerCase().includes(q)
				: parents.some((p) => folded.includes(p)))
		)
			return null;
		const nested =
			!show && !q && node && all.tree.some((n) => n.parent === t.id);
		const shut = folded.includes(t.id);
		const row = node ? undefined : all.rows.find((r) => r.id === t.id);
		const change = () =>
			set(
				!node && own && !picks.includes(t.id)
					? { ...pick, started: pick.started?.filter((id) => id !== t.id) }
					: { ...pick, [field]: toggle(picks, t.id) },
			);
		const below =
			removable && node ? Array.from(all.full.walk(t.id)).length : 0;
		const info = (
			<>
				{row ? (
					<Badge
						row={{ ...row, id: row.number ? String(row.number) : row.id }}
					/>
				) : (
					<Icon name="page" />
				)}
				<span title={t.name}>
					{t.name}
					{row?.number && !t.name.endsWith(`#${row.number}`) && (
						<small> #{row.number}</small>
					)}
				</span>
				{below > 0 && <small>and {below} below it</small>}
				{via && !own && <small>with {via}</small>}
				{removable && (
					<button
						type="button"
						className="take"
						aria-label={`Take out ${t.name}`}
						onClick={change}
					>
						<Icon name="close" />
					</button>
				)}
			</>
		);
		return (
			<div
				className="pick"
				key={key(t)}
				style={{ paddingLeft: !show && !q ? parents.length * 12 : 0 }}
			>
				{show ? (
					info
				) : (
					<>
						{nested ? (
							<button
								type="button"
								aria-label={`${shut ? "Unfold" : "Fold"} ${t.name}`}
								aria-expanded={!shut}
								onClick={() => fold(toggle(folded, t.id))}
							>
								<Icon name="chevron" />
							</button>
						) : (
							<i />
						)}
						<label>
							<input
								type="checkbox"
								checked={own || !!via}
								disabled={!own && !!via}
								aria-label={t.name}
								onChange={change}
							/>
							{info}
						</label>
					</>
				)}
			</div>
		);
	}
	const nodes = all.tree.map(page);
	const chats = all.rows
		.filter((r) => q || (!r.nodes.length && !r.pilot && r.activity !== "Done"))
		.map(chat);
	const selected = [...nodes, ...all.rows.map(chat)].filter((t) =>
		t.kind === "node" ? pick.roots.includes(t.id) : result.picked.has(t.id),
	);
	return (
		<Panel
			title="What is in it"
			close={close}
			cancel={() => {
				if (search && document.activeElement !== name.current) filter("");
				else close();
			}}
		>
			<div className="space-edit">
				<section>
					<header>
						<input
							ref={name}
							aria-label="Name of the space"
							value={pick.name}
							placeholder="Name"
							onChange={(e) => set({ ...pick, name: e.target.value })}
						/>
						{remove && (
							<button
								type="button"
								disabled={disabled}
								onClick={() => (confirm ? remove() : ask(true))}
							>
								{confirm ? "Confirm removal" : "Remove space"}
							</button>
						)}
						<button
							type="button"
							disabled={disabled || !pick.name.trim()}
							onClick={() => save({ ...pick, name: pick.name.trim() })}
						>
							Done
						</button>
					</header>
					<input
						aria-label="Find something to add"
						placeholder="Find a node or conversation…"
						value={search}
						onChange={(e) => filter(e.target.value)}
					/>
					<div>
						<h3>Nodes</h3>
						{nodes.map((t) => line(t))}
						<h3>Conversations{!q && " on no node"}</h3>
						{chats.map((t) => line(t))}
					</div>
				</section>
				<section>
					<h2>In {pick.name || "this space"} now</h2>
					<p>
						{result.tree.length} {result.tree.length === 1 ? "node" : "nodes"} ·{" "}
						{people.length}{" "}
						{people.length === 1 ? "conversation" : "conversations"}
					</p>
					<div>
						<h3>You put in</h3>
						{selected.map((t) => line(t, true, true))}
						<h3>Conversations</h3>
						{people.slice(0, 8).map((r) => line(chat(r), true))}
						{people.length > 8 && <p>{people.length - 8} more</p>}
					</div>
				</section>
			</div>
		</Panel>
	);
}
export function toggle(ids: string[], id: string) {
	return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

export function Placement({
	draft,
	list,
	space,
	target,
	launch,
	finish,
	attach,
	change,
	close,
}: {
	list: Space[];
	space: Space;
	target?: Target;
	launch: Launch;
	draft: { text: string; edit: (value: string) => void };
	finish: (target: Target, node: string) => void;
	attach: (id: string, node: string) => void;
	change: (space: string, id: string) => void;
	close: () => void;
}) {
	const [node, set] = useState("");
	const title = target?.name ?? "New conversation";
	return (
		<Panel title={title} close={close}>
			<section className="compose-any">
				<header>
					<b>{title}</b>
					<button type="button" aria-label="Close" onClick={close}>
						<Icon name="close" />
					</button>
				</header>
				{!target && (
					<Starter
						draft={draft}
						node={{ kind: "node", id: node, name: "" }}
						launch={launch}
						open={(t) => finish(t, node)}
					/>
				)}
				<select
					aria-label="Choose node"
					value={node}
					onChange={(e) =>
						target ? attach(target.id, e.target.value) : set(e.target.value)
					}
				>
					<option value="" disabled={!!target}>
						No node
					</option>
					{list[0].snapshot.tree.map((n) => (
						<option key={n.id} value={n.id}>
							{list[0]
								.path(n.id)
								.map((n) => n.name)
								.join(" / ")}
						</option>
					))}
				</select>
				{target
					? list.slice(1).map((s) => (
							<label key={s.id}>
								<input
									type="checkbox"
									checked={s.chats.includes(target.id)}
									onChange={() => change(s.id, target.id)}
								/>
								{s.name}
							</label>
						))
					: !node && <small>In {space.name}</small>}
			</section>
		</Panel>
	);
}
