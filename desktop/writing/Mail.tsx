import { useState } from "react";
import { peer, type ReaderProps } from "../conversation/contract";
import { Badge } from "../dashboard/Badge";
import { age, full, label, Open } from "../dashboard/TeamCard";
import { RowAction } from "../RowAction";
import { caption } from "../Screenshots";
import { Summary } from "../summary";
import type { Cards, Message, Report } from "./generated";
import "./mail.css";

export function ForYou({
	message: m,
	sender,
	now,
	reply,
}: {
	message: Message;
	now: number;
	sender?: string;
	reply: () => Promise<string | undefined>;
}) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const time = Date.parse(m.at);
	async function receive(done: boolean) {
		if (!sender || saving) return;
		setSaving(true);
		setError("");
		if (!done) {
			const issue = await reply();
			if (issue) {
				setSaving(false);
				setError(issue);
				return;
			}
		}
		const result = await window.pages
			.act(sender, { kind: "receive", request: m.requestId, done })
			.catch(() => undefined);
		setSaving(false);
		if (result?.outcome !== "applied")
			setError(
				result?.message ?? "Could not confirm. Check the message again.",
			);
	}
	return (
		<article className="pilot-choice letter" data-request={m.requestId}>
			<div>
				<strong>
					<bdi>{m.why}</bdi>
				</strong>
				<time dateTime={m.at} title={full.format(time)}>
					{age(now, time / 1000)}
				</time>
				<div className="letter-words">{caption(m.text)}</div>
				{m.issue && (
					<div className="reply-issue" role="status">
						{m.issue}
					</div>
				)}
				{error && <div role="alert">{error}</div>}
			</div>
			<div className="pilot-actions">
				<RowAction
					className="primary-choice"
					disabled={saving || !sender}
					onClick={() => void receive(false)}
				>
					Reply
				</RowAction>
				<RowAction
					disabled={saving || !sender}
					title="No reply needed"
					onClick={() => void receive(true)}
				>
					Done
				</RowAction>
			</div>
		</article>
	);
}

type Links = Pick<ReaderProps, "links" | "open">;

export function Letter({
	message: m,
	links,
	open,
	waiting,
}: Links & { message: Message | Report; waiting?: React.ReactNode }) {
	const from = m.sender && peer(links, m.sender);
	return (
		<div
			className="read-message letter"
			data-voice={m.sender ? "peer" : "user"}
		>
			{m.sender && (
				<div className="read-by">
					{m.sender === "terminal" ? (
						"Terminal"
					) : from ? (
						<Open
							target={{ kind: "conversation", id: from.id, name: from.name }}
							open={open}
							tip={label(from)}
						>
							<Badge row={from} />
							<bdi>{from.name}</bdi>
						</Open>
					) : (
						`Conversation #${m.sender}`
					)}
				</div>
			)}
			{m.why && (
				<strong>
					<bdi>{m.why}</bdi>
				</strong>
			)}
			{m.text && <div className="letter-words">{caption(m.text)}</div>}
			{waiting && <div className="letter-queue">{waiting}</div>}
		</div>
	);
}

export function Delivered({
	transfer,
	cards,
	raw,
	links,
	open,
}: Links & {
	transfer?: (id: string) => React.ReactNode;
	cards?: Cards;
	raw: string;
}) {
	const count = (cards?.reports.length ?? 0) + (cards?.messages.length ?? 0);
	return (
		<div className="read-delivery">
			{cards?.messages.map(
				(m) =>
					transfer?.(`mail:${m.requestId}`) ?? (
						<Letter key={m.requestId} message={m} links={links} open={open} />
					),
			)}
			{cards?.reason && <div className="read-note">{cards.reason}</div>}
			{cards?.paused && (
				<div className="read-note">Your goal is still paused.</div>
			)}
			{cards?.reports.map(
				(m) =>
					transfer?.(`stop:${m.id}`) ?? (
						<Letter key={m.id} message={m} links={links} open={open} />
					),
			)}
			<details>
				<Summary>
					{count || cards?.reason
						? "What the recipient received"
						: "Rig delivery"}
				</Summary>
				<pre>{raw}</pre>
			</details>
		</div>
	);
}
