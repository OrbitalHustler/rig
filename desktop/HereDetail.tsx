import { Badge } from "./dashboard/Badge";
import type { Snapshot } from "./dashboard/contract";
import { age, full } from "./dashboard/TeamCard";
import type { Conversation } from "./workspace";
export function label(row: Conversation) {
	const provider = row.provider === "codex" ? "Codex" : "Claude";
	return row.number === null ? provider : `${provider} #${row.number}`;
}

export function HereDetail({
	row,
	state,
	details,
	line,
}: {
	row: Conversation;
	state?: Snapshot["rows"][number];
	details?: string;
	line?: string;
}) {
	const identity = label(row);
	return (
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
				!row.name.endsWith(` #${row.number}`) && <small>#{row.number}</small>}
			{state && state.since !== null && (
				<small title={full.format(state.since * 1000)}>
					{age(Date.now() / 1000, state.since)}
				</small>
			)}
			{line && <span className="here-line">{line}</span>}
		</span>
	);
}
