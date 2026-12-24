type Message =
	| { role: "user"; texts: string[]; clientId: string | null }
	| { role: "assistant"; text: string; phase: string | null };
export type Turn = {
	id: string;
	status: string;
	messages: Message[];
};

export function Turns({ turns, from }: { turns: Turn[]; from?: number }) {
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
