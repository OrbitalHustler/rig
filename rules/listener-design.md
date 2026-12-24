# See without joining

Three private Codex 0.179.0 trials heard all nine fast terminal turns become active and idle.
In all three, a fresh passive thread/read saw waitingOnApproval, and thread/goal/updated arrived both on a terminal pause during work and on an idle goal change without a status change.
A status read could still say active while the next history read already showed completion. Use the turn for activity.

One connection reads metadata, goal and the latest turn for each conversation on startup, reconnect, status or goal changes and a ten-second sweep.
Core matches replies by request ID. Each chat has at most one outstanding request. Up to 32 chats progress at a time, in arrival order. Private Codex rejected some requests on all four unbounded starts at 200 chats. All four bounded starts completed.
A timeout retires that ID and leaves only its chat unchecked. Late replies are ignored. A broken socket invalidates all outstanding requests.
Notifications only mark threads for another read. No subscription, resume, request handling or settings change.
Only the serialized reader publishes snapshots. The rules use UUIDv7 for identity and Done, and a single permission or answer flag for a running turn.
Request details and question counts wait for Act. A failed read leaves the conversation visibly stale.

During goal continuation, history briefly returned interrupted without an end time, then inProgress for the same UUID.
A fresh read can correct that provisional cut. Discard a read invalidated before its final reply.

Only Codex orders its history. Reverting can make an earlier UUID current again, so accept a fresh latest read even when it moves backwards.
Keep refresh order across connections and retain each thread’s first loss time until its next successful read.

Read the latest turn last with `itemsView: "summary"`. Replace the optional line on every Read alongside the rules input. For ended turns use the last agentMessage.text. For running turns take the first userMessage and its first text content. Codex does not identify the sender reliably. Without a message, label the current active goal.objective as a goal. Otherwise leave the line blank. A passive client can hear active before the initiating item exists, without any further notification when it appears. The next status change or ten-second refresh picks it up.

Private Codex 0.179.0 returned the entire initiating text during work. After 32 commands printing 4 KiB each, the running summary was 4,858 bytes including a 4,000-character second line. The listener keeps only the first nonblank line up to 160 characters. Two successive goal turns returned empty items and the objective came from thread/goal/get.

On private Codex 0.179.0 a turn with 32 commands printing 4 KiB each returned just the user and agent messages in summary. Compact UTF-8 JSON results measured 648 bytes without items, 3,741 in summary and 147,708 in full. Message size can still vary.
