import { useLayoutEffect, useState } from "react";
import { useDialog } from "./conversation-actions";
import { type JournalEntry, range, Source } from "./journal";
import { Reference } from "./reference";
import type { Workspace } from "./workspace";
import "./journal-links.css";

type Key = { rig: string; to: number };
export type Links = {
	incoming: { rig: string; entry: JournalEntry }[];
	outgoing: (Key & { page: number })[];
};
export type Membership = Key & { linked: boolean };

function Dialog({
	title,
	pending,
	close,
	children,
}: {
	title: string;
	pending: boolean;
	close: () => void;
	children: React.ReactNode;
}) {
	const ref = useDialog();
	return (
		<dialog
			className="conversation-actions journal-links"
			ref={ref}
			aria-label={title}
			onCancel={(e) => {
				if (pending) e.preventDefault();
				else close();
			}}
		>
			<div className="watch-heading">
				<strong>{title}</strong>
				<button type="button" disabled={pending} onClick={close}>
					Done
				</button>
			</div>
			{children}
		</dialog>
	);
}

export function useJournalLinks(
	workspace: Workspace,
	page: number | null,
	rig?: string,
) {
	const [snapshot, setData] = useState<{
		live: string;
		revision: number;
		links: Links;
	}>();
	const [failed, fail] = useState(false);
	const [revision, reload] = useState(0);
	const [saving, save] = useState(false);
	const [uncertain, warn] = useState(false);
	const [view, open] = useState<Key | "incoming">();
	const picker = view === "incoming" ? undefined : view;
	if (picker && picker.rig !== rig) open(undefined);
	const [source, inspect] = useState<Key>();
	const live = [page, rig, ...workspace.pages.map((p) => p.id)].join(",");
	const data = snapshot?.live === live ? snapshot.links : undefined;
	const { offline } = workspace.drafts;
	const loading = offline || saving || snapshot?.revision !== revision || !data;
	useLayoutEffect(() => {
		let current = true;
		inspect(undefined);
		fail(false);
		if (!saving && !offline)
			window.pages.journalLinks(page, rig).then(
				(result) => {
					if (current) setData({ live, revision, links: result });
				},
				() => {
					if (current) {
						setData(undefined);
						fail(true);
					}
				},
			);
		return () => {
			current = false;
		};
	}, [page, rig, live, saving, revision, offline]);
	async function change(target: number, membership: Membership) {
		save(true);
		warn(false);
		try {
			await window.pages.setJournalLink(target, membership);
		} catch {
			warn(true);
		} finally {
			save(false);
			reload((n) => n + 1);
		}
	}
	const rows = new Map(workspace.conversations.map((c) => [c.key, c]));
	const incoming =
		data?.incoming.flatMap((item) => {
			const row = rows.get(item.rig);
			return row?.bound && row.provider === "codex" ? [{ ...item, row }] : [];
		}) ?? [];
	const selected = incoming.find(
		(i) => i.rig === source?.rig && i.entry.to === source.to,
	);
	function close() {
		open(undefined);
		warn(false);
		inspect(undefined);
	}
	// Keep the outcome with the initiating entry through the post-write read.
	const pending =
		saving ||
		(!offline && !failed && revision > 0 && snapshot?.revision !== revision);
	const status = offline ? (
		<p role="alert">
			{uncertain
				? "Change unconfirmed. Reconnect to check saved links."
				: "Reconnect to read journal links."}
		</p>
	) : failed ? (
		<div role="alert">
			Journal links unavailable.{" "}
			<button type="button" onClick={() => reload((n) => n + 1)}>
				Retry
			</button>
		</div>
	) : loading ? (
		<p>{saving ? "Saving…" : "Reading links…"}</p>
	) : uncertain ? (
		<p role="alert">Change unconfirmed. Check the saved links below.</p>
	) : null;
	const targets = new Map<string, Set<number>>();
	for (const item of data?.outgoing ?? []) {
		const key = `${item.rig}:${item.to}`;
		const pages = targets.get(key) ?? new Set<number>();
		pages.add(item.page);
		targets.set(key, pages);
	}
	const linked = ({ rig, to }: Key) =>
		targets.get(`${rig}:${to}`) ?? new Set<number>();
	const destinations = picker && linked(picker);
	return {
		action: ({ rig, to }: Key) => {
			const count = linked({ rig, to }).size;
			return (
				<button
					type="button"
					aria-haspopup="dialog"
					disabled={!workspace.canManage}
					onClick={() => open({ rig, to })}
				>
					{count ? `Pages · ${count}` : "Link pages…"}
				</button>
			);
		},
		button: failed
			? status
			: incoming.length > 0 && (
					<button
						type="button"
						aria-haspopup="dialog"
						onClick={() => open("incoming")}
					>
						Journal links · {incoming.length}
					</button>
				),
		dialog:
			picker && destinations ? (
				<Dialog
					title="Link journal entry to pages"
					close={close}
					pending={pending}
				>
					{status}
					<div className="link-options">
						{workspace.pages.map((p) => (
							<label key={p.id}>
								<input
									type="checkbox"
									aria-disabled={loading || !workspace.canManage}
									checked={destinations.has(p.id)}
									onChange={(e) =>
										!loading &&
										workspace.canManage &&
										change(p.id, { ...picker, linked: e.target.checked })
									}
								/>
								<Reference node={{ id: p.id, title: p.title || "Untitled" }} />
							</label>
						))}
					</div>
				</Dialog>
			) : (
				view === "incoming" &&
				page !== null && (
					<Dialog
						title="Linked journal entries"
						close={close}
						pending={pending}
					>
						{status}
						{selected ? (
							<Source
								key={`${selected.rig}:${selected.entry.to}`}
								id={selected.rig}
								entry={selected.entry}
								back={() => inspect(undefined)}
							/>
						) : (
							<section>
								{data && !incoming.length && <p>No linked entries.</p>}
								{incoming.map(({ rig, entry, row }) => (
									<article key={`${rig}:${entry.to}`}>
										<strong>
											<Reference chat={{ ...row, name: row.name || "Codex" }} />
										</strong>
										<p dir="auto">{entry.body}</p>
										<button
											type="button"
											disabled={loading}
											onClick={() => inspect({ rig, to: entry.to })}
										>
											{range(entry)}
										</button>
										<button
											type="button"
											disabled={loading || !workspace.canManage}
											onClick={() =>
												change(page, { rig, to: entry.to, linked: false })
											}
										>
											Unlink
										</button>
									</article>
								))}
							</section>
						)}
					</Dialog>
				)
			),
	};
}
