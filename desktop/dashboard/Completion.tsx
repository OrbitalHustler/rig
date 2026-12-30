import { useState } from "react";
import { RowAction } from "../RowAction";
import type { Conversation } from "./contract";
import type { See } from "./see";

export function Completion({
	row,
	see,
	compact = false,
}: {
	row?: Conversation;
	see: See;
	compact?: boolean;
}) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	if (!row?.action || !row.turn || !row.history || !see.available) return null;
	const { id, turn, history, action } = row;
	const label = action === "Done" ? "Mark done" : "Undo Done";
	return (
		<RowAction
			className="chat-completion"
			data-action={action}
			disabled={saving}
			aria-label={`${label} ${row.name}`}
			title={error || label}
			onClick={async () => {
				setSaving(true);
				const result = await see.act({ id, turn, history, action });
				setSaving(false);
				setError(
					result === "applied"
						? ""
						: result === "stale"
							? "Conversation changed. Check the latest reply."
							: `${action} unconfirmed. Check the refreshed list.`,
				);
			}}
		>
			{error ? <span role="alert">Retry</span> : compact ? action : label}
		</RowAction>
	);
}
