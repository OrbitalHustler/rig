import type { Snapshot } from "./dashboard/contract";
import { age, full } from "./dashboard/TeamCard";
import { Stamp } from "./date";
import { Reference } from "./reference";
import type { Conversation } from "./workspace";
export function label(row: Conversation) {
	const provider = row.provider === "codex" ? "Codex" : "Claude";
	return row.number === null ? provider : `${provider} #${row.number}`;
}

export function HereDetail({
	row,
	state,
	since = state?.since,
	details,
	line,
	location,
	until,
}: {
	row: Conversation;
	since?: number | null;
	state?: Snapshot["rows"][number];
	details?: string;
	line?: string;
	location?: string;
	until?: number;
}) {
	const name = row.name && row.name !== label(row) ? row.name : null;
	return (
		<span
			className="here-detail"
			id={details}
			data-unnamed={!name || undefined}
		>
			<Reference
				chat={{
					name,
					number: row.number,
					agent: row.provider,
					key: row.key,
				}}
				state={state}
			/>
			{until !== undefined ? (
				<small>
					until <Stamp at={until} mode="day" />
				</small>
			) : (
				since != null && (
					<small title={full.format(since * 1000)}>
						{age(Date.now() / 1000, since)}
					</small>
				)
			)}
			{location && <small className="from-home">{location}</small>}
			{line && <span className="here-line">{line}</span>}
		</span>
	);
}
