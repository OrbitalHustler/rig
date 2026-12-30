import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { TeamTree } from "./beside/TeamTree";
import { Chat } from "./chat";
import { ConversationActions } from "./conversation-actions";
import { attention, teamView } from "./dashboard/groups";
import { AwayUndo } from "./dashboard/Inbox";
import { excerpt, workerAttention } from "./dashboard/TeamCard";
import { directory, emptySearch, PastDetail, SearchBar } from "./directory";
import { Finder } from "./finder";
import { FolderChips } from "./folders";
import { chatTarget, Neighbors } from "./frame/Companions";
import { HereDetail, label } from "./HereDetail";
import { Icon } from "./icon";
import { LinkAction } from "./journal";
import { useJournalLinks } from "./journal-links";
import { Marks } from "./marks";
import type { Linked } from "./nodes/linked";
import { Summary } from "./summary";

import type { Conversation, Provider, Reply, Workspace } from "./workspace";
import "./conversations.css";

function boundConversation(row: Conversation) {
	return row.bound || !!row.ready;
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

import { type Choice, Models, useSelection } from "./nodes/Models";
export function Conversations({
	workspace,
	node,
}: {
	node?: Linked;
	workspace: Workspace;
}) {
	const page = node?.page ?? null;
	const [form, setForm] = useState<Reply & { provider: Provider }>();
	const [selectedModel, selectModel] = useState<Choice>();
	const { choice, ready } = useSelection("", selectedModel, form?.provider);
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
	const [query, change] = useState(emptySearch);
	const see = workspace.see;
	const scope =
		page === null && !query.everywhere
			? workspace.directory
			: workspace.conversations;
	const groups = node?.groups;
	const rows = node?.rows ?? scope;
	const [older, fold] = useState(false);
	const [search, find] = useState("");
	const [more, show] = useState<string[]>([]);
	const past =
		page === null
			? directory(rows, workspace.pages, see.snapshot, query)
			: undefined;
	const states = new Map(see.snapshot?.rows.map((row) => [row.id, row]));
	const activity = (row: Conversation) => see.status(row.number);
	const middle = workspace.navigation.middle;
	const panel = workspace.navigation.panels.get(page);
	const { journals } = workspace.navigation;
	const selected = middle ?? (node ? node.selected : panel?.key);
	const select = (key?: string) =>
		middle && key
			? workspace.middle(key)
			: workspace.panel(
					key && !rows.some((row) => row.key === key) ? null : page,
					key,
				);
	const [actions, setActions] = useState<string>();
	// Folding affects browsing and new recipients, never a saved relationship.
	const peers = workspace.conversations.filter(boundConversation);
	const chat = peers.find((row) => row.key === selected);
	const target = workspace.canManage && rows.find((row) => row.key === actions);
	// Losing eligibility ends the interaction, even if a save retry restores it.
	if (actions && !target) setActions(undefined);
	const pending = (page === null ? workspace.conversations : rows).filter(
		(row) => !row.bound && !row.ready,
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
		selectModel(undefined);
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
		if (request.action === "start" || request.action === "link")
			change(emptySearch);
		setNotice(
			reply.message
				? row?.number
					? `#${row.number} · ${reply.message}`
					: reply.message
				: "",
		);
	}
	const links = useJournalLinks(workspace, page, chat?.key);
	const opened = useRef<HTMLDivElement>(null);
	const selectedCard = groups
		?.flatMap((g) => g.cards)
		.find((c) => c.lines.some((l) => l.member === chat));
	const root = selectedCard?.lines[0].member.key;
	const [hiddenTeams, setHiddenTeams] = useState(
		() =>
			new Set<string>(
				localStorage.getItem("rig.hiddenTeams")?.split(",").filter(Boolean),
			),
	);
	const hidden = root !== undefined && hiddenTeams.has(root);
	function toggleTeam() {
		if (!root) return;
		const next = new Set(hiddenTeams);
		if (hidden) next.delete(root);
		else next.add(root);
		setHiddenTeams(next);
		localStorage.setItem("rig.hiddenTeams", [...next].join(","));
	}
	// Follow the open card through priority changes until the user scrolls away.
	const focusChat = useRef<string | undefined>(undefined);
	const anchor = useRef<{ root: string; top: number } | undefined>(undefined);
	const remember = useCallback(() => {
		const card = opened.current;
		const list = card?.parentElement;
		anchor.current = undefined;
		if (!root || middle || !card || !list) return;
		const top =
			card.getBoundingClientRect().top - list.getBoundingClientRect().top;
		if (top >= -2 && top + card.offsetHeight <= list.clientHeight + 2)
			anchor.current = { root, top };
	}, [root, middle]);
	useLayoutEffect(() => {
		const card = opened.current;
		const list = card?.parentElement;
		if (!root || middle || !card || !list) return;
		let follow = true;
		let height = list.clientHeight;
		const scrolled = () => {
			if (height !== list.clientHeight) return;
			const rect = card.getBoundingClientRect();
			const pane = list.getBoundingClientRect();
			follow = rect.bottom <= pane.bottom + 2 && rect.bottom > pane.top;
		};
		const reveal = () => {
			card.scrollIntoView({ block: "nearest" });
			card.querySelector(".write-send")?.scrollIntoView({ block: "nearest" });
			remember();
		};
		if (focusChat.current === chat?.key) {
			focusChat.current = undefined;
			card
				.querySelector<HTMLTextAreaElement>(".ready-chat textarea")
				?.focus({ preventScroll: true });
		}
		reveal();
		list.addEventListener("scroll", scrolled);
		// Only follow a visible card. Scrolling the list deliberately releases it.
		const observer = new ResizeObserver(() => {
			height = list.clientHeight;
			if (follow) reveal();
		});
		observer.observe(list);
		return () => {
			observer.disconnect();
			list.removeEventListener("scroll", scrolled);
		};
	}, [middle, root, chat?.key, remember]);
	useLayoutEffect(() => {
		const card = opened.current;
		const list = card?.parentElement;
		const before = anchor.current;
		if (card && list && root && !middle && before?.root === root)
			list.scrollTop +=
				card.getBoundingClientRect().top -
				list.getBoundingClientRect().top -
				before.top;
		remember();
	});

	const reader = chat && (
		<LinkAction key={chat.key} value={links.action}>
			<Chat
				workspace={workspace}
				inline={page !== null}
				links={
					!middle &&
					page !== null &&
					(chat.home !== page || chat.nodes.some((n) => n !== page)) ? (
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
				rows={peers}
				row={chat}
				openPeer={(key, where) =>
					where ? workspace.middle(key, where === "background") : select(key)
				}
				activity={activity(chat)}
				see={see}
				close={() => (middle ? workspace.returnFromChat() : select(undefined))}
			/>
		</LinkAction>
	);
	const first = useRef<string | undefined>(undefined);
	const newId = useId();
	async function create() {
		if (page === null) return;
		setNotice("");
		focusChat.current = crypto.randomUUID();
		const rig = await workspace.createChat(page, focusChat.current);
		if (!rig) {
			setNotice("Creation unconfirmed. Check the list before trying again.");
			return;
		}
	}
	const actionsBar = (
		<div className="new-conversation">
			{page !== null && (
				<button
					type="button"
					className="make-conversation"
					onClick={create}
					disabled={!workspace.canManage}
				>
					<Icon name="plus" />
					{rows.length ? "New conversation" : "Create conversation"}
				</button>
			)}
			{page === null &&
				(["claude", "codex"] as const).map((provider) => (
					<button
						type="button"
						popoverTarget={past ? newId : undefined}
						popoverTargetAction="hide"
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
				popoverTarget={past ? newId : undefined}
				popoverTargetAction="hide"
				disabled={!workspace.canManage}
				onClick={browse}
			>
				<Icon name="link" /> Link existing Codex
			</button>
			{links.button}
		</div>
	);
	const refocus = useRef<string | undefined>(undefined);
	useLayoutEffect(() => {
		refocus.current = undefined;
	});
	function toggle(key: string, close = false) {
		if (node && !middle && workspace.canNavigate) refocus.current = key;
		select(close ? undefined : key);
	}
	function render(
		row: Conversation,
		item?: ReturnType<typeof directory>[number],
		part?: "member" | "heading",
	) {
		const visit =
			page !== null && row.home !== page && !row.nodes.includes(page)
				? row.stretches?.find((s) => s.node === page)
				: undefined;
		const identity = label(row);
		const state = states.get(String(row.number));
		const done = see.snapshot?.settled?.[String(row.number)];
		const status = row.ready
			? "Ready"
			: page !== null && !state && typeof done === "number"
				? "Done"
				: activity(row);

		const local = page !== null;
		const expanded = local && chat?.key === row.key;
		const actionable = workspace.canManage;
		const line = state?.line && excerpt(state.line);
		const undo =
			page === null &&
			see.snapshot?.putAwayUndo.find(
				(click) => click.id === String(row.number),
			);
		const member = part === "member";
		const heading = part === "heading";
		const root = selectedCard?.lines[0];
		const waiting =
			heading &&
			root?.member === row &&
			selectedCard &&
			workerAttention(root.row, selectedCard.lines);
		const details = `conversation-${row.key}${heading ? "-heading" : ""}`;
		return (
			<>
				<fieldset
					className={
						expanded && !middle && !member ? "session chat-bar" : "session"
					}
					aria-label={heading ? "Selected conversation" : identity}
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
						ref={(button) => {
							if (button && !heading && refocus.current === row.key) {
								refocus.current = undefined;
								button.focus({ preventScroll: expanded });
							}
						}}
						aria-label={
							expanded && !middle && !member
								? "Close conversation"
								: local
									? [
											row.name,
											identity,
											row.provider === "claude" && row.profile,
											row.imported && "Linked",
											boundConversation(row) ? status : "Uncertain",
										]
											.filter(Boolean)
											.join(" ")
									: undefined
						}
						aria-expanded={row.key === selected}
						disabled={!boundConversation(row) || !workspace.canNavigate}
						title={local ? (row.name ?? identity) : `Read in Rig · ${row.cwd}`}
						onAuxClick={(e) => {
							if (e.button === 1) workspace.middle(row.key, true);
						}}
						onClick={(e) => {
							if (e.ctrlKey || e.metaKey || e.altKey)
								return workspace.middle(row.key, e.ctrlKey || e.metaKey);
							if (!expanded && visit?.ended != null)
								return workspace.middle(row.key, false, visit.id);
							if (e.detail === 1) first.current = row.key;
							toggle(row.key, expanded);
						}}
					>
						{local ? (
							<HereDetail
								since={state ? state.since : done}
								row={row}
								state={state}
								details={details}
								until={visit?.ended ?? undefined}
								location={
									row.home === page
										? row.main
											? "Main"
											: undefined
										: row.home && row.nodes.includes(page)
											? `from ${workspace.pages.find((p) => p.id === row.home)?.title || `#${row.home}`}`
											: undefined
								}
								line={member ? undefined : line}
							/>
						) : (
							item && (
								<PastDetail
									status={status}
									item={item}
									state={state}
									id={details}
								/>
							)
						)}
						{!boundConversation(row) ? (
							<span className="uncertain">
								{state?.reason === "Starting" ? "Starting" : "Uncertain"}
							</span>
						) : (
							(local ||
								row.ready ||
								(status &&
									["Working", "Asleep", "Asks permission", "Checking"].includes(
										status,
									))) && (
								<small className="activity" data-state={status}>
									{status ?? "Unavailable"}
								</small>
							)
						)}
						{waiting && <span className="team-attention">{waiting}</span>}
					</button>

					{row.name && (
						<span
							aria-hidden="true"
							className="session-hint"
							data-name={row.name}
						/>
					)}
					{!member && <Marks target={chatTarget(row)} where="card" />}
					{undo && (
						<AwayUndo key={JSON.stringify(undo)} see={see} click={undo} />
					)}
					{heading && selectedCard && (
						<button
							type="button"
							className="team-toggle"
							aria-expanded={!hidden}
							aria-label={hidden ? "Show team" : "Hide team"}
							onClick={toggleTeam}
						>
							Team{hidden && teamView(selectedCard.lines).needs > 0 ? " ●" : ""}
						</button>
					)}
					{expanded && !member && (
						<button
							type="button"
							className="chat-expand"
							aria-label="Open in middle"
							onClick={() => workspace.middle(row.key)}
						>
							↗
						</button>
					)}
					{!(member && expanded) && (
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
				</fieldset>
				{row.unsent && !heading && (
					<div className="conversation-notice" role="status">
						{row.provider === "codex" ? "Codex" : "Claude"} launch uncertain.
						Check before starting another conversation.
					</div>
				)}
				{row.unsent && !heading && (
					<details className="unsent-first">
						<Summary>First message · Not sent</Summary>
						<p>{row.unsent}</p>
					</details>
				)}
			</>
		);
	}
	function section(group: Linked["groups"][number]) {
		const { name, cards, limit } = group;
		const history = group.form === "older";
		const chosen = !!selectedCard && cards.includes(selectedCard);
		const expanded = more.includes(name);
		const filter = search.trim().toLowerCase();
		const visible = cards.filter((card, index) =>
			card.lines.some(({ row, member: r }) => {
				if (!r.bound || r === chat || r.main) return true;
				if (history)
					return (
						(older || chosen) &&
						[r.name, label(r), r.cwd].some((s) =>
							s?.toLowerCase().includes(filter),
						)
					);
				return expanded || index < limit || attention(row);
			}),
		);
		return [
			history ? (
				<div className="older" key={name}>
					<button
						type="button"
						aria-expanded={older || chosen}
						onClick={() => {
							if (chosen) select(undefined);
							fold(!(older || chosen));
							find("");
						}}
					>
						{older || chosen ? "⌄" : "›"} Older · {cards.length}
					</button>
					{(older || chosen) && (
						<input
							aria-label="Search older conversations"
							type="search"
							value={search}
							onChange={(e) => find(e.target.value)}
							placeholder="Search older conversations"
						/>
					)}
					{(older || chosen) && !visible.length && (
						<p>No conversations found</p>
					)}
				</div>
			) : (
				<h2 key={name}>{name}</h2>
			),
			...visible.map((card) => {
				const { lines } = card;
				const active =
					card === selectedCard && chat
						? String(chat.number ?? chat.key)
						: undefined;
				// Keep the selected reader mounted when its pilot or section changes.
				return (
					<div
						key={active ? "open" : lines[0].member.key}
						className="conversation-item"
						data-open={!!active}
						hidden={!!form && !active}
						ref={active ? opened : null}
					>
						{lines.length > 1 ? (
							active && hidden ? null : (
								<TeamTree lines={lines} active={active}>
									{({ member }) =>
										render(member, undefined, active ? "member" : undefined)
									}
								</TeamTree>
							)
						) : (
							render(lines[0].member)
						)}
						{active && chat && lines.length > 1 && (
							<div className="team-heading">
								{render(chat, undefined, "heading")}
							</div>
						)}
						{active && reader}
					</div>
				);
			}),
			!history && (expanded || visible.length < cards.length) && (
				<button
					className="more-here"
					ref={(button) => {
						if (
							button &&
							refocus.current &&
							cards.some(
								(card) =>
									!visible.includes(card) &&
									card.lines.some((l) => l.member.key === refocus.current),
							)
						)
							button.focus();
					}}
					type="button"
					key={`${name}more`}
					onClick={() =>
						show(expanded ? more.filter((n) => n !== name) : [...more, name])
					}
				>
					{expanded ? "Show fewer" : `${cards.length - visible.length} more`}
				</button>
			),
		];
	}
	// Move siblings around a fixed reader slot. Moving the reader itself in
	// the DOM closes native dialogs and resets scroll during a live reorder.
	const items = groups?.flatMap(section) ?? [];
	const index = items.findIndex((item) => item && item.key === "open");
	const slot = index < 0 ? items.length : index;
	const list = (
		<div
			onScroll={remember}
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
			{page !== null && !rows.length && <h2>Conversations</h2>}
			{page !== null && <FolderChips workspace={workspace} node={page} />}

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
							No note text is sent.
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
					<Models
						node=""
						initial={choice}
						provider={form.provider}
						onChoice={selectModel}
					/>
					<div className="actions">
						<button
							type="button"
							className="start"
							disabled={!form.key || !confirmed || !ready}
							onClick={() =>
								form.key &&
								act({
									action: "start",
									choice,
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
			{past && !form && (
				<SearchBar
					newId={newId}
					actions={actionsBar}
					query={query}
					change={change}
					count={past.length}
					space={workspace.all ? undefined : workspace.current.choice.name}
				/>
			)}
			{past?.map((item, i) => (
				<div key={item.row.key} hidden={!!form} className="conversation-item">
					{item.heading !== past[i - 1]?.heading && <h3>{item.heading}</h3>}
					{render(item.row, item)}
				</div>
			))}
			{items.slice(0, slot)}
			{items[slot] ??
				(node && middle && chat && (
					<div key="open" className="conversation-item" data-open="true">
						{reader}
					</div>
				))}
			{items.slice(slot + 1)}
			{!form && !past && actionsBar}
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
						target.ready
							? undefined
							: () => {
									setActions(undefined);
									void act({ action: "check", key: target.key });
								}
					}
					key={target.key}
					marks={
						selectedCard?.lines.some((l) => l.member === target) && (
							<Marks target={chatTarget(target)} where="card" />
						)
					}
					row={target}
					close={() => setActions(undefined)}
					read={(key) => {
						setActions(undefined);
						toggle(key);
					}}
					restart={() => {
						setActions(undefined);
						void act({ action: "restart", key: target.key });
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
