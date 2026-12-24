import { age, Time } from "../conversation/Message";
import { RowAction } from "../RowAction";
import type { Mail } from "./contract";
import type { Controls } from "./Panel";

export function Inbox({
	mail,
	now,
	act,
	disabled,
	show,
}: Controls & { mail: Mail[]; now: number }) {
	function row(card: Mail) {
		const { id, from, text, atMs, closed, read, editing, draft = "" } = card;
		return (
			<article key={id}>
				<div>
					<strong>{from}</strong>
					<Time at={atMs} label={age(now, atMs)} />
					<span>
						{closed
							? "Closed"
							: editing
								? "Taken out while you edit"
								: read
									? "Read"
									: "Not read yet"}
					</span>
				</div>
				{editing ? (
					<textarea
						rows={2}
						aria-label="Change message"
						value={draft}
						onChange={(e) =>
							act({ kind: "change", id, text: e.currentTarget.value })
						}
					/>
				) : (
					<button
						type="button"
						className="mail-text"
						onClick={() => show(card.moment)}
					>
						{text}
					</button>
				)}
				{closed ? <p>✓ {closed}</p> : card.later && <p>Later · {card.later}</p>}
				{!closed && (
					<div>
						{editing ? (
							<>
								<button
									type="button"
									className="card-primary"
									disabled={disabled || !draft.trim()}
									onClick={() => act({ kind: "replace", id, text: draft })}
								>
									Put back
								</button>
								<button
									type="button"
									onClick={() => act({ kind: "cancel", id })}
								>
									Leave it as it was
								</button>
							</>
						) : (
							card.editable &&
							!read && (
								<>
									<RowAction
										disabled={disabled}
										onClick={() => act({ kind: "now", id })}
									>
										Send now
									</RowAction>
									<button
										type="button"
										disabled={disabled}
										onClick={() => act({ kind: "edit", id })}
									>
										Edit
									</button>
									<RowAction
										disabled={disabled}
										onClick={() => act({ kind: "remove", id })}
									>
										Remove
									</RowAction>
								</>
							)
						)}
					</div>
				)}
			</article>
		);
	}
	const open = mail.filter((c) => !c.closed);
	const closed = mail.filter((c) => c.closed);
	return (
		<section className="card-inbox" aria-label="Inbox">
			{open.length ? open.map(row) : <p>Nothing open.</p>}
			{closed.length > 0 && (
				<>
					<h2>Closed</h2>
					{closed.map(row)}
				</>
			)}
		</section>
	);
}
