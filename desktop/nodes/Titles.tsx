import { useState } from "react";
import { createPortal } from "react-dom";
import { useDialog } from "../conversation-actions";
import type { Conversation, Page, Workspace } from "../workspace";
import { useChange } from "./Home";

type Subject = { workspace: Workspace; disabled?: boolean } & (
	| { page: Page; row?: never }
	| { row: Conversation; page?: never }
);

function Glyph({ icon }: { icon: "lock" | "unlock" | "spark" }) {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.65"
			strokeLinejoin="round"
			strokeLinecap="round"
			aria-hidden="true"
		>
			{icon === "spark" ? (
				<path d="M10 4Q10 12 2 13Q10 14 10 22Q11 14 19 13Q11 12 10 4ZM19 2V8M16 5H22" />
			) : (
				<>
					<rect x="5" y="10" width="14" height="11" rx="2" />
					<path
						d={
							icon === "lock"
								? "M8 10V7a4 4 0 0 1 8 0v3"
								: "M8 10V7a4 4 0 0 1 8 0"
						}
					/>
					<path d="M12 15v2" />
				</>
			)}
		</svg>
	);
}
export function Titles(props: Subject) {
	const { workspace: w, page, row } = props;
	const locked = page ? w.lockedTitles.has(page.id) : !!row.titleLocked;
	const current = page ? page.title : (row.name ?? "");
	const proposed = page
		? (w.proposals[page.id] ?? [])
		: row.proposal
			? [row.proposal]
			: [];
	const [show, set] = useState(false);
	const { apply, error, busy } = useChange();
	const lockLabel =
		(locked ? "Unlock title for this " : "Lock title for this ") +
		(page ? "node" : "conversation");
	const disabled = !!props.disabled || busy || !w.canManage;
	return (
		<span className="title-tools">
			<button
				type="button"
				aria-label={lockLabel}
				title={
					locked
						? "Unlock to allow title suggestions"
						: "Lock to stop title suggestions"
				}
				disabled={disabled}
				data-locked={locked}
				onClick={() =>
					void apply(
						page
							? { action: "lockNode", node: page.id, locked: !locked }
							: { action: "lockChat", rig: row.key, locked: !locked },
					)
				}
			>
				<Glyph icon={locked ? "lock" : "unlock"} />
			</button>
			{locked && row && (
				<button
					type="button"
					disabled={disabled}
					onClick={() => set(true)}
					aria-label="Edit conversation title"
				>
					Edit
				</button>
			)}
			{!locked && (
				<button
					type="button"
					aria-label={
						page
							? "Suggest titles for this node"
							: "Suggest titles for this conversation"
					}
					title={
						proposed.length
							? "Review suggested titles"
							: "Suggest a clearer title"
					}
					data-offer={!!proposed.length}
					disabled={disabled}
					onClick={() => set(true)}
				>
					<Glyph icon="spark" />
				</button>
			)}
			{error && <small role="alert">{error}</small>}
			{show &&
				createPortal(
					<Names
						key={page?.id ?? row?.key}
						subject={props}
						current={current}
						proposed={proposed}
						locked={locked}
						close={() => set(false)}
					/>,
					document.body,
				)}
		</span>
	);
}

function Names({
	subject,
	current,
	proposed,
	locked,
	close,
}: {
	subject: Subject;
	current: string;
	proposed: string[];
	locked: boolean;
	close: () => void;
}) {
	const { page, row, workspace } = subject;
	const dialog = useDialog();
	const [initial] = useState(current);
	const [choices, offer] = useState(proposed);
	const [hint, guide] = useState("");
	const [thinking, wait] = useState(false);
	const [notice, report] = useState("");
	const [custom, type] = useState(current);
	const { apply, busy, error } = useChange();
	const [initialLock] = useState(locked);
	const stale = locked !== initialLock || initial !== current;
	const disabled =
		stale || thinking || busy || !workspace.canManage || subject.disabled;
	async function choose(title: string) {
		if (disabled || !title.trim()) return;
		if (page) workspace.edit(page.id, { title: title.trim() });
		else if (
			!(await apply({
				action: "rename",
				rig: row.key,
				previous: row.name ?? null,
				locked,
				title: title.trim(),
			}))
		)
			return;
		close();
	}
	async function suggest() {
		if (disabled) return;
		wait(true);
		report("");
		try {
			if (!(await workspace.saveBeforeReading())) throw Error("Save failed");
			const names = await window.pages.suggestTitles({
				node: page?.id,
				rig: row?.key,
				hint,
				current,
				previous: choices,
			});
			if (names.length) offer(names);
			else
				report(
					"No clear alternatives yet. Add a hint or edit the title directly.",
				);
		} catch {
			report(
				"Couldn’t get suggestions. Check the saved title and Codex connection.",
			);
		} finally {
			wait(false);
		}
	}
	return (
		<dialog
			ref={dialog}
			className="title-choices"
			aria-label="Title suggestions"
			onCancel={close}
		>
			<header>
				<strong>{page ? "Node title" : "Conversation title"}</strong>
				<button type="button" onClick={close}>
					Close
				</button>
			</header>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					void choose(custom);
				}}
			>
				<input
					aria-label="Edit title"
					disabled={disabled}
					maxLength={page ? undefined : 96}
					value={custom}
					placeholder="Untitled"
					onChange={(e) => type(e.target.value)}
				/>
				<button
					type="submit"
					disabled={disabled || !custom.trim() || current === custom.trim()}
				>
					Save
				</button>
			</form>
			{stale ? (
				<p role="alert">
					The title or lock changed. Reopen to see its current state.
				</p>
			) : locked ? (
				<small>Suggestions are off. Saving keeps this title locked.</small>
			) : (
				<>
					{choices.length > 0 && (
						<section>
							<small>Choose a title</small>
							{choices.map((t) => (
								<button
									type="button"
									disabled={disabled}
									key={t}
									onClick={() => void choose(t)}
								>
									{t}
								</button>
							))}
						</section>
					)}
					<form
						onSubmit={(e) => {
							e.preventDefault();
							void suggest();
						}}
					>
						<input
							aria-label="Naming hint"
							placeholder="Optional hint, e.g. focus on account switching"
							maxLength={400}
							value={hint}
							onChange={(e) => guide(e.target.value)}
							disabled={disabled}
						/>
						<button type="submit" disabled={disabled}>
							{thinking
								? "Thinking…"
								: choices.length
									? "Try again"
									: "Suggest"}
						</button>
					</form>
					<small>
						Uses Codex once with{" "}
						{page
							? "a note excerpt and recent contributions across chats"
							: "the saved request, summary and contributions"}
						. You choose what to keep.
					</small>
				</>
			)}
			{(notice || error) && <p role="status">{notice || error}</p>}
		</dialog>
	);
}
