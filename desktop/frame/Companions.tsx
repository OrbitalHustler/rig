import { type ReactNode, useState } from "react";
import { key } from "../beside/related";
import { Chat } from "../chat";
import type { Target } from "../dashboard/contract";
import { LinkAction } from "../journal";
import { useJournalLinks } from "../journal-links";
import { Marks } from "../marks";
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
					r.bound && r.provider === "codex" && r.nodes.includes(Number(t.id)),
			)
			.map(chatTarget);
	const nodes = w.rowFor(t)?.nodes ?? [];
	return w.pages
		.filter((p) => nodes.includes(p.id))
		.map((p) => ({ kind: "node", id: String(p.id), name: nameOf(p) }));
}
export function Neighbors({
	workspace: w,
	from,
	held,
}: {
	workspace: Workspace;
	from: Target;
	held?: boolean;
}) {
	const links = linked(w, from);
	if (!links.length) return null;
	return (
		<div className="neighbors">
			{links.map((t) => (
				<button
					type="button"
					key={key(t)}
					onAuxClick={(e) => {
						if (e.button === 1) w.openTarget(t, true);
					}}
					onClick={(e) => {
						if (held || e.altKey || e.ctrlKey || e.metaKey || e.detail > 1)
							w.openTarget(t, e.ctrlKey || e.metaKey);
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
	return (
		<LinkAction value={links.action}>
			<Chat
				inline={!held}
				middle={false}
				row={row}
				rows={w.conversations.filter((r) => r.bound && r.provider === "codex")}
				settings={w.journals}
				places={w.navigation.reading}
				see={w.see}
				activity={w.see.status(row.number)}
				journal={w.navigation.journals.has(row.key)}
				showJournal={(open) => w.journal(row.key, open)}
				expand={() => w.middle(row.key)}
				openPeer={(id) => w.middle(id)}
				close={() => (held ? w.mark({ held: undefined }) : w.beside())}
				links={<Neighbors workspace={w} from={chatTarget(row)} held={held} />}
			/>
			{links.dialog}
		</LinkAction>
	);
}
export function Companions({
	workspace: w,
	owner,
	render,
}: {
	workspace: Workspace;
	owner: Target;
	render: (t: Target) => ReactNode;
}) {
	const [more, show] = useState(false);
	const state = w.navigation.sides.get(key(owner));
	const related = linked(w, owner);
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
		const from = source && w.resolveTarget(source);
		return (
			<div className="companion" key={key(t)} data-open={open}>
				<div className="companion-heading">
					<button
						type="button"
						aria-expanded={open}
						title={t.name}
						onClick={(e) => {
							if (e.altKey || e.detail > 1 || e.ctrlKey || e.metaKey)
								w.openTarget(t, e.ctrlKey || e.metaKey);
							else w.beside(open ? undefined : t);
						}}
					>
						{t.name}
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
							onClick={() => w.openTarget(t)}
						>
							↗
						</button>
					)}
					{source && (
						<button
							type="button"
							aria-label={`Remove ${t.name}`}
							onClick={() => w.forget([t])}
						>
							×
						</button>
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
