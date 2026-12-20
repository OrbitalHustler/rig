import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import type { Provider, Reply, Workspace } from "./workspace";
import "./conversations.css";

export function Conversations({
	workspace,
	page,
}: {
	workspace: Workspace;
	page: number;
}) {
	const [form, setForm] = useState<Reply & { provider: Provider }>();
	const [notice, setNotice] = useState("");
	const message = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (notice) message.current?.scrollIntoView({ block: "nearest" });
	}, [notice]);
	const rows = workspace.conversations.filter((row) => row.page === page);
	const pending = rows.filter((row) => !row.bound);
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
				? row
					? `#${row.number} · ${reply.message}`
					: reply.message
				: "",
		);
	}
	return (
		<div className="conversations">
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
				</div>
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
					{form.nodes && (
						<div>
							Start trusts all current and future page directories for this
							account under <span className="trust-path">{form.nodes}</span>.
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
							Uncertain{" "}
							{pending
								.map(
									(row) =>
										`${row.provider === "codex" ? "Codex" : "Claude"} #${row.number}`,
								)
								.join(", ")}
							. Start a separate conversation anyway.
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
			{!form &&
				rows.map((row) => (
					<div className="session" key={row.key}>
						<button
							type="button"
							disabled={!row.bound || !workspace.canManage}
							title={
								row.provider === "codex"
									? `Open in Herdr App · ${row.cwd}`
									: `Open in Herdr App · ${row.cwd}. A simultaneous stop can cause native attach to restart Claude.`
							}
							onClick={() => act({ action: "open", key: row.key })}
						>
							<b>
								{row.provider === "claude" ? "Claude" : "Codex"} #{row.number}
							</b>
							<span>
								{row.profile} · {row.cwd}
							</span>
							{row.bound ? "↗" : "Uncertain"}
						</button>
						<button
							type="button"
							disabled={!workspace.canManage}
							onClick={() => act({ action: "check", key: row.key })}
						>
							Check
						</button>
					</div>
				))}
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
}
