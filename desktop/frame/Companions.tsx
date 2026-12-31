import { type ReactNode, useState } from "react";
import { key } from "../beside/related";
import { Chat } from "../chat";
import { openMode, type Target } from "../dashboard/contract";
import { HereDetail } from "../HereDetail";
import { LinkAction } from "../journal";
import { useJournalLinks } from "../journal-links";
import { Marks } from "../marks";
import type { Linked } from "../nodes/linked";
import { RowAction } from "../RowAction";
import { nameOf } from "../tree";
import type { Conversation, Workspace } from "../workspace";

export function chatTarget(row: Conversation): Target {
	return {
		kind: "conversation",
		id: String(row.number),
		name: row.name ?? `Codex #${row.number}`,
	};
}
function linked(w: Workspace, t: Target): Target[] {
	if (t.kind === "node")
		return w.conversations
			.filter(
				(r) =>
					(r.bound || r.ready) &&
					(r.home === Number(t.id) || r.nodes.includes(Number(t.id))),
			)
			.map(chatTarget);
	const chat = w.rowFor(t);
	const nodes = chat ? [chat.home, ...chat.nodes] : [];
	return w.pages
		.filter((p) => nodes.includes(p.id))
		.map((p) => ({ kind: "node", id: String(p.id), name: nameOf(p) }));
}
export function Neighbors({
	workspace: w,
	from,
	held,
	exclude,
}: {
	workspace: Workspace;
	from: Target;
	held?: boolean;
	exclude?: Target;
}) {
	const links = linked(w, from).filter(
		(t) => !exclude || key(t) !== key(exclude),
	);
	if (!links.length) return null;
	return (
		<div className="neighbors">
			{links.map((t) => (
				<button
					type="button"
					key={key(t)}
					onAuxClick={(e) => {
						if (e.button === 1) w.openTarget(t, "background");
					}}
					onClick={(e) => {
						const mode = openMode(e) ?? (e.detail > 1 ? "middle" : undefined);
						if (held || mode) w.openTarget(t, mode);
						else w.beside(t, from);
					}}
				>
					{t.name}
				</button>
			))}
		</div>
	);
}
export function CompanionChat({
	workspace: w,
	row,
	held,
}: {
	workspace: Workspace;
	row: Conversation;
	held: boolean;
}) {
	const links = useJournalLinks(w, null, row.key);
	const target = chatTarget(row);
	const origin =
		!held && w.owner
			? w.navigation.sides
					.get(key(w.owner))
					?.extra.find((x) => key(x.target) === key(target))?.source
			: undefined;
	return (
		<LinkAction value={links.action}>
			<Chat
				workspace={w}
				inline={!held}
				middle={false}
				row={row}
				rows={w.conversations.filter((r) => r.bound)}
				settings={w.journals}
				places={w.navigation.reading}
				see={w.see}
				activity={w.see.status(row.number)}
				journal={w.navigation.journals.has(row.key)}
				showJournal={(open) => w.journal(row.key, open)}
				expand={() => w.openChat(row.key, "middle")}
				close={() => (held ? w.mark({ held: undefined }) : w.beside())}
				links={
					<Neighbors workspace={w} from={target} held={held} exclude={origin} />
				}
			/>
			{links.dialog}
		</LinkAction>
	);
}
export function Companions({
	workspace: w,
	owner,
	node,
	render,
}: {
	workspace: Workspace;
	owner: Target;
	node?: Linked;
	render: (t: Target) => ReactNode;
}) {
	const [more, show] = useState(false);
	const state = w.navigation.sides.get(key(owner));
	const related = node ? node.rows.map(chatTarget) : linked(w, owner);
	const known = new Set(related.map(key));
	const extra = (state?.extra ?? []).filter(
		(x) => !known.has(key(x.target)) && w.resolveTarget(x.target),
	);
	const selected = state?.open;
	const shown = more ? extra : extra.slice(0, 3);
	const current = extra.find((x) => selected === key(x.target));
	if (current && !shown.includes(current)) shown[2] = current;
	function card(t: Target, source?: Target) {
		const open = selected === key(t);
		const row = t.kind === "conversation" ? w.rowFor(t) : undefined;
		const state = row && w.see.snapshot?.rows.find((r) => r.id === t.id);
		const status = row && w.see.status(row.number);
		const from = source && w.resolveTarget(source);
		return (
			<div className="companion" key={key(t)} data-open={open}>
				<div className="companion-heading" data-chat={!!row}>
					<button
						type="button"
						aria-expanded={open}
						aria-label={t.name}
						title={t.name}
						onClick={(e) => {
							const mode = openMode(e) ?? (e.detail > 1 ? "middle" : undefined);
							if (mode) w.openTarget(t, mode);
							else w.beside(open ? undefined : t);
						}}
					>
						{row ? (
							<>
								<HereDetail row={row} state={state} />
								<small className="activity" data-state={status}>
									{status ?? "Unavailable"}
								</small>
							</>
						) : (
							t.name
						)}
					</button>
					{from && (
						<button
							className="from"
							type="button"
							onClick={() =>
								w.beside(from, known.has(key(from)) ? undefined : t)
							}
						>
							from {from.name}
						</button>
					)}
					<Marks target={t} where="card" />
					{open && (
						<button
							type="button"
							aria-label={`Open ${t.name} in middle`}
							onClick={() => w.openTarget(t, "middle")}
						>
							↗
						</button>
					)}
					{source && (
						<RowAction
							aria-label={`Remove ${t.name}`}
							onClick={() => w.forget([t])}
						>
							×
						</RowAction>
					)}
				</div>
				{open && render(t)}
			</div>
		);
	}
	if (!extra.length && (owner.kind === "node" || !related.length)) return null;
	return (
		<div className="companions">
			{!!extra.length && (
				<>
					<h3>
						Also open{" "}
						<button
							type="button"
							onClick={() => w.forget(extra.map((x) => x.target))}
						>
							Close all
						</button>
					</h3>
					{shown.map(({ target, source }) =>
						card(w.resolveTarget(target) ?? target, source),
					)}
					{extra.length > 3 && (
						<button type="button" onClick={() => show(!more)}>
							{more ? "Show fewer" : `${extra.length - 3} more`}
						</button>
					)}
				</>
			)}
			{owner.kind === "conversation" && !!related.length && (
				<>
					<h3>Nodes</h3>
					{related.map((t) => card(t))}
				</>
			)}
		</div>
	);
}
