# See without joining

Three private Codex 0.179.0 trials heard all nine fast terminal turns become active and idle.
In all three, a fresh passive thread/read saw waitingOnApproval, and thread/goal/updated arrived both on a terminal pause during work and on an idle goal change without a status change.
A status read could still say active while the next history read already showed completion. Use the turn for activity.

One connection rereads status, latest turn and goal on startup, reconnect and status or goal changes.
Notifications only mark threads for another read. No subscription, resume, request handling or settings change.
Only the serialized reader publishes snapshots. The rules use UUIDv7 for identity and Done, and a single permission or answer flag for a running turn.
Request details and question counts wait for Act. A failed read leaves the conversation visibly stale.

During goal continuation, history briefly returned interrupted without an end time, then inProgress for the same UUID.
A fresh read can correct that provisional cut. Discard a read invalidated before its final reply.

Only Codex orders its history. Reverting can make an earlier UUID current again, so accept a fresh latest read even when it moves backwards.
Keep refresh order across connections and retain each thread’s first loss time until its next successful read.
