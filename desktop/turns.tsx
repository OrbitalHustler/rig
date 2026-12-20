import type { Assignment } from "./workspace";

type Message =
	| { role: "user"; texts: string[]; clientId: string | null }
	| { role: "assistant"; text: string; phase: string | null };
export type Turn = {
	assignment?: Assignment;
	id: string;
	status: string;
	messages: Message[];
};

export function Turns({
	turns,
	from,
	notify,
	disabled,
}: {
	turns: Turn[];
	from?: number;
	notify?: (assignment?: Assignment) => void;
	disabled?: boolean;
}) {
	return (
		<>
			{turns.map((turn, index) => (
				<div className="turn" key={turn.id}>
					<small>
						{from !== undefined && `Turn ${from + index + 1} · `}
						{turn.status}
					</small>
					{turn.messages.length === 0 && "No text messages"}
					{Array.from(turn.messages.entries(), ([ordinal, m]) => (
						// Messages have only their ordinal in a read-only turn snapshot.
						<div className={m.role} key={`${turn.id}-${ordinal}`}>
							<b>
								{m.role === "user"
									? "User"
									: m.phase === "commentary"
										? "Codex · Update"
										: "Codex"}
							</b>
							{m.role === "user" && notify && turn.assignment && (
								<button
									type="button"
									disabled={disabled}
									onClick={() => notify(turn.assignment)}
								>
									Notify on completion…
								</button>
							)}
							<div>
								{(m.role === "user" ? m.texts.join("\n") : m.text) || "No text"}
							</div>
						</div>
					))}
				</div>
			))}
		</>
	);
}
