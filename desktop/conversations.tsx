import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Chat } from "./chat";
import { ConversationActions } from "./conversation-actions";
import { Badge } from "./dashboard/Badge";
import { AwayUndo } from "./dashboard/Inbox";
import { age, excerpt, full } from "./dashboard/TeamCard";
import { Finder } from "./finder";
import { chatTarget, Neighbors } from "./frame/Companions";
import { Icon } from "./icon";
import { LinkAction } from "./journal";
import { useJournalLinks } from "./journal-links";
import { Marks } from "./marks";
import { nameOf } from "./tree";
import type { Conversation, Provider, Reply, Workspace } from "./workspace";
import "./conversations.css";

function label(row: Conversation) {
	const provider = row.provider === "codex" ? "Codex" : "Claude";
	return row.number === null ? provider : `${provider} #${row.number}`;
}

function boundCodex(row: Conversation) {
	return row.bound && row.provider === "codex";
}

function relative(updated: number | null) {
	if (!updated) return "Time unknown";
	const seconds = Math.floor(Date.now() / 1000) - updated;
	if (seconds < -60) return "Time unknown";
	if (seconds < 60) return "Just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
	if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
	return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(
		-Math.floor(seconds / 86400),
		"day",
	);
}

export function Conversations({
	workspace,
	page,
}: {
	workspace: Workspace;
	page: number | null;
}) {
	const [form, setForm] = useState<Reply & { provider: Provider }>();
	const [picker, setPicker] = useState<Reply>();
	async function browse() {
		setNotice("");
		setPicker({});
		const reply = await workspace.conversation(page, { action: "browse" });
		setPicker((current) => current && reply);
	}
	const [notice, setNotice] = useState("");
	const message = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (notice) message.current?.scrollIntoView({ block: "nearest" });
	}, [notice]);
	const titles = new Map(
		workspace.pages.map((node) => [node.id, nameOf(node)]),
	);
	const [showAll, expand] = useState(false);
	const directory =
		page === null ? workspace.directory : workspace.conversations;
	const regular = directory.filter(
		(row) => !row.nodes.length || row.nodes.some((id) => titles.has(id)),
	);
	const away = directory.length - regular.length;
	const visible = page === null && showAll ? directory : regular;
	const rows =
		page === null ? visible : visible.filter((row) => row.nodes.includes(page));
	const see = workspace.see;
	const states = new Map(see.snapshot?.rows.map((row) => [row.id, row]));
	const activity = (row: Conversation) => see.status(row.number);
	const middle = workspace.navigation.middle;
	const panel = workspace.navigation.panels.get(page);
	const { journals } = workspace.navigation;
	// A newly published link can move the open card into the normal list.
	const open =
		page !== null && workspace.navigation.sides.get(`node/${page}`)?.open;
	const selected =
		middle ??
		panel?.key ??
		(open
			? rows.find((r) => `conversation/${r.number}` === open)?.key
			: undefined);
	const select = (key?: string) =>
		middle && key
			? workspace.middle(key)
			: workspace.panel(
					key && !rows.some((row) => row.key === key) ? null : page,
					key,
				);
	const [actions, setActions] = useState<string>();
	// Folding affects browsing and new recipients, never a saved relationship.
	const peers = workspace.conversations.filter(boundCodex);
	const here = rows.filter(boundCodex);
	const chat = (page === null ? peers : here).find(
		(row) => row.key === selected,
	);
	const target = workspace.canManage && rows.find((row) => row.key === actions);
	// Losing eligibility ends the interaction, even if a save retry restores it.
	if (actions && !target) setActions(undefined);
	const pending = (page === null ? workspace.conversations : rows).filter(
		(row) => !row.bound,
	);
	const keys = pending.map((row) => row.key);
	const [approval, setApproval] = useState("");
	const identity = keys.join(",");
	const confirmed = !pending.length || approval === identity;
	async function preview(provider: Provider) {
		const reply = await workspace.conversation(page, {
			action: "preview",
			provider,
		});
		if (!reply) return;
		setApproval("");
		setNotice("");
		setForm({ ...reply, provider });
	}
	async function act(request: Parameters<Workspace["conversation"]>[1]) {
		const row =
			"key" in request
				? rows.find((row) => row.key === request.key)
				: undefined;
		setNotice("");
		const reply = await workspace.conversation(page, request);
		if (!reply) return;
		setForm(undefined);
		setNotice(
			reply.message
				? row?.number
					? `#${row.number} · ${reply.message}`
					: reply.message
				: "",
		);
	}
	const links = useJournalLinks(workspace, page, chat?.key);
	const reveal = useCallback(
		(item: HTMLDivElement | null) => {
			if (!middle) item?.scrollIntoView({ block: "nearest" });
		},
		[middle],
	);
	const reader = chat && (
		<LinkAction value={links.action}>
			<Chat
				inline={page !== null}
				links={
					!middle && page !== null ? (
						<Neighbors workspace={workspace} from={chatTarget(chat)} />
					) : undefined
				}
				places={workspace.navigation.reading}
				settings={workspace.journals}
				middle={!!middle}
				expand={() => workspace.middle(chat.key)}
				journal={middle ? journals.has(middle) : !!panel?.journal}
				showJournal={(value) =>
					middle
						? workspace.journal(middle, value)
						: workspace.panel(page, chat.key, value)
				}
				key={chat.key}
				rows={peers}
				row={chat}
				openPeer={select}
				activity={activity(chat)}
				see={see}
				close={() => (middle ? workspace.returnFromChat() : select(undefined))}
			/>
		</LinkAction>
	);
	const first = useRef<string | undefined>(undefined);
	const list = (
		<div
			onClickCapture={(e) => {
				// Unfolding a lower row can put its reader under the second click.
				const key = first.current;
				first.current = undefined;
				if (key && e.detail === 2 && !e.ctrlKey && !e.metaKey && !e.altKey) {
					e.preventDefault();
					e.stopPropagation();
					workspace.middle(key);
				}
			}}
			className={
				page === null ? "conversations directory" : "conversations here"
			}
		>
			{page !== null && <h2>Here now</h2>}
			{!form && (
				<div className="new-conversation">
					{(["claude", "codex"] as const).map((provider) => (
						<button
							type="button"
							key={provider}
							disabled={!workspace.canManage}
							onClick={() => preview(provider)}
						>
							<Icon name="plus" /> New{" "}
							{provider === "claude" ? "Claude" : "Codex"}
						</button>
					))}
					<button
						type="button"
						disabled={!workspace.canManage}
						onClick={browse}
					>
						<Icon name="link" /> Link existing Codex
					</button>
					{links.button}
				</div>
			)}
			{picker && (
				<Finder
					key={picker.message ?? "inventory"}
					title="Link existing Codex conversation"
					heading={
						<div className="link-heading">
							<strong>Link existing Codex conversation</strong>
							<span>↑ ↓ Select · Enter to link</span>
						</div>
					}
					items={picker.candidates ?? []}
					close={() => setPicker(undefined)}
					search="Search name, preview, folder or ID"
					noMatch="No matching conversations"
					empty={
						picker.message ? (
							<>
								{picker.message}{" "}
								<button type="button" onClick={browse}>
									Try again
								</button>
							</>
						) : picker.candidates ? (
							"No saved Codex conversations available to link."
						) : (
							"Loading conversations…"
						)
					}
					getMatches={(threads, q) =>
						threads.filter((t) =>
							[t.name, t.preview, t.cwd, t.id, t.source].some((v) =>
								v?.toLowerCase().includes(q),
							),
						)
					}
					choose={(item) => act({ action: "link", key: item.id })}
					render={(t) => (
						<>
							<span
								className="thread"
								title={[t.name, t.preview, t.cwd, t.source, t.id]
									.filter(Boolean)
									.join("\n")}
							>
								<b>{t.name ?? t.preview ?? "Untitled conversation"}</b>
								{t.name && <span>{t.preview ?? "No preview available"}</span>}
								<span className="origin">
									<bdi>{t.source ?? "Unknown source"}</bdi> · <bdi>{t.cwd}</bdi>
								</span>
							</span>
							<small>
								{relative(t.updated)}
								<span>{t.id.slice(-10)}</span>
							</small>
						</>
					)}
				/>
			)}
			{form && (
				<div className="launch">
					<strong>
						New {form.provider === "claude" ? "Claude Code" : "Codex"}{" "}
						conversation
					</strong>
					<div>
						Local{" "}
						{form.profile && (
							<>
								· {form.provider === "claude" ? "CCAM" : "Codex home"}{" "}
								<b>{form.profile}</b>
							</>
						)}
					</div>
					{form.cwd && <span className="folder-path">{form.cwd}</span>}
					{form.provider === "codex" && form.key && (
						<div>
							The shared daemon saves an empty thread with a generated Rig name.
							Herdr uses the thread ID as its terminal title. No note text is
							sent.
						</div>
					)}
					{form.trustRoot && (
						<div>
							Start trusts all current and future conversation folders for this
							account under <span className="trust-path">{form.trustRoot}</span>
							.
						</div>
					)}
					{form.message && <div>{form.message}</div>}
					{pending.length > 0 && (
						<label>
							<input
								type="checkbox"
								checked={confirmed}
								onChange={(e) => setApproval(e.target.checked ? identity : "")}
							/>
							Uncertain {pending.map(label).join(", ")}. Start a separate
							conversation anyway.
						</label>
					)}
					<div className="actions">
						<button
							type="button"
							className="start"
							disabled={!form.key || !confirmed}
							onClick={() =>
								form.key &&
								act({
									action: "start",
									key: form.key,
									acknowledged: confirmed ? keys : [],
								})
							}
						>
							{form.provider === "claude"
								? "Start in background"
								: "Start Codex"}
						</button>
						<button type="button" onClick={() => setForm(undefined)}>
							Cancel
						</button>
					</div>
				</div>
			)}
			{page === null && !form && away > 0 && (
				<button
					type="button"
					className="put-away"
					aria-expanded={showAll}
					onClick={() => expand(!showAll)}
				>
					<Icon name="chevron" /> Put away · {away}
				</button>
			)}
			{rows.map((row) => {
				const identity = label(row);
				const state = states.get(String(row.number));
				const codex = row.provider === "codex";
				const local = page !== null;
				const expanded = local && chat?.key === row.key;
				const actionable =
					(local || (codex && row.bound)) && workspace.canManage;
				const line = state?.line && excerpt(state.line);
				const undo =
					page === null &&
					see.snapshot?.putAwayUndo.find(
						(click) => click.id === String(row.number),
					);
				const details = `conversation-${row.key}`;
				return (
					<div
						key={row.key}
						className="conversation-item"
						hidden={!!form && !expanded}
						data-open={expanded}
						ref={expanded ? reveal : null}
					>
						<fieldset
							className={expanded && !middle ? "session chat-bar" : "session"}
							aria-label={identity}
							onContextMenu={(e) => {
								if (!actionable) return;
								e.preventDefault();
								e.currentTarget
									.querySelector("button")
									?.focus({ preventScroll: true });
								setActions(row.key);
							}}
						>
							<button
								type="button"
								className="session-open"
								aria-label={
									expanded && !middle
										? "Close conversation"
										: local
											? [
													!codex && "Herdr",
													row.name,
													identity,
													row.provider === "claude" && row.profile,
													row.imported && "Linked",
													row.bound ? activity(row) : "Uncertain",
												]
													.filter(Boolean)
													.join(" ")
											: undefined
								}
								aria-expanded={codex ? row.key === selected : undefined}
								disabled={
									!row.bound ||
									!(codex ? workspace.canNavigate : workspace.canManage)
								}
								title={
									row.provider === "codex"
										? local
											? (row.name ?? identity)
											: `Read in Rig · ${row.name ? `${row.name} · ` : ""}${row.cwd}`
										: `Open in Herdr App · ${row.cwd}. A simultaneous stop can cause native attach to restart Claude.`
								}
								onAuxClick={(e) => {
									if (e.button === 1 && codex) workspace.middle(row.key, true);
								}}
								onClick={(e) => {
									if (!codex) return act({ action: "open", key: row.key });
									if (e.ctrlKey || e.metaKey || e.altKey)
										return workspace.middle(row.key, e.ctrlKey || e.metaKey);
									if (e.detail === 1) first.current = row.key;
									select(expanded ? undefined : row.key);
								}}
							>
								{local ? (
									<span className="here-detail" id={details}>
										<Badge
											row={
												state ?? {
													id: String(row.number ?? row.key),
													agent: row.provider,
												}
											}
										/>
										<bdi>
											{row.name && row.name !== identity
												? row.name
												: row.number !== null
													? `#${row.number}`
													: identity}
										</bdi>
										{row.name &&
											row.number !== null &&
											!row.name.endsWith(` #${row.number}`) && (
												<small>#{row.number}</small>
											)}
										{state && state.since !== null && (
											<small title={full.format(state.since * 1000)}>
												{age(Date.now() / 1000, state.since)}
											</small>
										)}
										{line && !expanded && (
											<span className="here-line">{line}</span>
										)}
									</span>
								) : (
									<>
										{!codex && (
											<span className="open-label">
												Herdr <span aria-hidden="true">↗</span>
											</span>
										)}
										<span id={details} className="session-details">
											<strong>
												{state && (
													<span aria-hidden="true">
														<Badge row={state} />
													</span>
												)}
												<bdi>{row.name ?? identity}</bdi>
												{state && state.since !== null && (
													<small title={full.format(state.since * 1000)}>
														{age(Date.now() / 1000, state.since)}
													</small>
												)}
											</strong>
											<span className="session-meta">
												{row.name && <span>{identity}</span>}
												{row.imported && <span className="linked">Linked</span>}
												<bdi>
													{row.provider === "claude" && `${row.profile} · `}
													{page === null
														? row.nodes
																.map((id) => titles.get(id))
																.filter(Boolean)
																.join(" · ") ||
															(row.nodes.length ? "Put away" : "No node")
														: row.cwd}
												</bdi>
											</span>
										</span>
									</>
								)}
								{!row.bound ? (
									<span className="uncertain">Uncertain</span>
								) : (
									row.provider === "codex" && (
										<small className="activity" data-state={activity(row)}>
											{activity(row) ?? "Unavailable"}
										</small>
									)
								)}
							</button>

							{row.name && (
								<span
									aria-hidden="true"
									className="session-hint"
									data-name={row.name}
								/>
							)}
							{codex && <Marks target={chatTarget(row)} where="card" />}
							{undo && (
								<AwayUndo key={JSON.stringify(undo)} see={see} click={undo} />
							)}
							{expanded && (
								<button
									type="button"
									className="chat-expand"
									aria-label="Open in middle"
									onClick={() => workspace.middle(row.key)}
								>
									↗
								</button>
							)}
							{!local && codex && (
								<button
									type="button"
									title={`Open in Herdr App · ${row.name ? `${row.name} · ` : ""}${row.cwd}`}
									aria-describedby={details}
									disabled={!row.bound || !workspace.canManage}
									onClick={() => act({ action: "open", key: row.key })}
								>
									Herdr ↗
								</button>
							)}
							{(local || (codex && row.bound)) && (
								<button
									type="button"
									aria-label="Conversation actions"
									className="session-more"
									aria-describedby={details}
									title="Conversation actions (Shift+F10)"
									aria-haspopup="dialog"
									disabled={!workspace.canManage}
									onClick={() => setActions(row.key)}
								>
									•••
								</button>
							)}
							{!local && (
								<button
									type="button"
									aria-describedby={details}
									disabled={!workspace.canManage}
									onClick={() => act({ action: "check", key: row.key })}
								>
									Check
								</button>
							)}
						</fieldset>
						{expanded && reader}
					</div>
				);
			})}
			{notice && (
				<div ref={message} className="conversation-notice" aria-live="polite">
					{notice}
					<button type="button" onClick={() => act({ action: "list" })}>
						Refresh list
					</button>
				</div>
			)}
		</div>
	);
	return (
		<>
			{list}
			{links.dialog}
			{target && (
				<ConversationActions
					check={
						page === null
							? undefined
							: () => {
									setActions(undefined);
									void act({ action: "check", key: target.key });
								}
					}
					key={target.key}
					row={target}
					rows={peers}
					close={() => setActions(undefined)}
					read={(key) => {
						setActions(undefined);
						select(key);
					}}
					herdr={() => {
						setActions(undefined);
						void act({ action: "open", key: target.key });
					}}
				/>
			)}
			{middle && !chat && <div role="alert">Conversation unavailable</div>}
			{page === null && reader}
		</>
	);
}
