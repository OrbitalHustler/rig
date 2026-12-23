# What needs attention?

Step 1, See, watches Rig conversations and accepts Done. It sends nothing.
Core routes each input to one Rig conversation and serializes decisions.
The dashboard and command both use the same view.

## One call

1. Core loads that conversation’s live `Rows` and supplies Unix seconds.
2. `rows.decide(input, now)` applies one fact or an authorized Done request.
3. On `Changed`, Core commits the updated rows with author, cause and previous values. `Unchanged` and `Stale` need no write.
4. `rows.view(now)` derives state, reason, section, request counts and watch status. Refresh on changes and time boundaries. A deadline needs no write.

## What Core supplies

Sources below use Codex 0.179.0 types from `codex app-server generate-ts --out DIR`.
Core maps each thread to the same Rig conversation on both paths.

| Input field | Source |
| --- | --- |
| Turn.id | `Turn.id` from turn notifications or history |
| Turn.position | Core assigns increasing positions from one in ascending `thread/turns/list` order. Match live IDs to history and never reuse a position for a replacement ID after a revert |
| Turn.phase | `status` inProgress gives Running. Any ended turn missing `completedAt` gives Abandoned. Otherwise interrupted gives Interrupted(time), completed gives Completed(time), failed gives Failed(time) or UsageLimited for `error.codexErrorInfo = usageLimitExceeded` |
| Goal.current.status, updated | `thread/goal/get` returns null (clear) or `ThreadGoal.status` and `updatedAt` in seconds |
| Goal.sequence | Core orders distinct snapshots from serialized current reads per conversation, retaining the last sequence across restarts and reusing it on repeats |
| Native.position | Map approval or input params’ `turnId` to Turn.position. For `serverRequest/resolved` look up the opening by request ID |
| Native.id.daemon, Observe.daemon | Core assigns an increasing incarnation when the daemon process changes, using the socket peer PID and process start identity |
| Native.id.number | Core keys the server request’s `id` or resolution’s `requestId` within that incarnation, interning string IDs separately from numeric IDs |
| Native.status | Command, file and permissions approval methods give Permission. `item/tool/requestUserInput` gives Question from `isBlocking` and `questions.length`. Resolution gives Resolved |
| Observe.watch, version | Core orders connection loss (NotWatching since loss time), readback (CatchingUp) and completion (Current) by a persisted transition counter |
| Done(position) | Return the position of the stop shown in this conversation’s view |

A goal belongs to the conversation. Goal notifications trigger a fresh read.
Their nullable turn ID cannot identify a turn and the server supplies no version.
Order changes at observation, before any delayed delivery. A failed read keeps the previous evidence and watch warning.
Only a turn end creates attention. Show the current goal beside the turn, even after Done.
An active goal gives a completed turn one minute for continuation. A usage-limit turn error qualifies for Resume all.
A goal status alone cannot prove a cut. Codex handles [usage errors during a turn](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/ext/goal/src/extension.rs#L429-L456) and can [apply a lower budget immediately](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/state/src/runtime/goals.rs#L1342-L1386).
A same-second change and reversal while disconnected may be invisible.

Core owns the contiguous readback cursor, including unfinished turns.
Buffer live news during catch-up and refresh pending requests before reporting Current.
Read sleeping chats without opening them. On import start with the latest outcome.
See retains the latest turn, one current goal, watch observation, native requests and one Done receipt.
The one-conversation input excludes unrelated rows by construction.

## Invariants

- Empty chats stay off the dashboard.
- A running script counts as Working.
- A lost connection preserves the last observed work.
- Reading back a missed finish shows it once.
- A late start never reopens an ended turn.
- A future native request cannot change an earlier turn.
- A timed interruption says Stopped by you.
- A cut without an end time belongs in Resume all.
- A local failure appears in Your turn.
- An unchanged active goal continues across turns.
- A goal without turns stays off the dashboard.
- An active goal gets one minute from the later of its update and turn end.
- Replay never extends the goal deadline.
- A blocking native request says Needs you.
- A nonblocking question keeps Working in Your turn.
- A resolved native request stays resolved.
- A new daemon can reuse a request number.
- Done applies only to the observed turn.
- A goal change cannot reopen Done.
- Done leaves the dashboard after 24 hours.
- Repeating a fact changes nothing.
- Live news and shuffled readback converge on the same rows.

Run `CARGO_BUILD_JOBS=4 nice -n 19 cargo test -p rig-rules`.
The random test prints its seed on failure.

## Later steps

Act adds sends, stops, resumes and permission answers. Together adds teams, waits, inboxes and Asleep.
A conversation then reports to the user or one conversation. A wait names a result, user card or deadline.
An open card can carry a Later note. A closed card records what was done.
Deliveries group exact messages and card revisions under a Rig ID. Read means entry into a turn.
Core commits before acting and feeds results back as facts.

## Accepted decisions for this and later steps

| Where the accounts differ or leave a gap | Decision |
| --- | --- |
| No first turn, old imports, or missing history | Keep empty chats off the dashboard with “No turns yet”, show only the latest imported outcome initially, and flag stale or unavailable evidence separately without guessing a cut. |
| Rig down versus Codex down, terminal Escape versus crash | Keep last known state with “Not watching” until readback. Treat a timed interrupt as Stopped by you, an abandoned turn or usage limit as disruption, and a local error as one stop for its owner. Every cut without an end time belongs in Resume all. |
| Done during a hold, new work after Stop | Done hides the interruption but keeps the hold. New mail or another stop has a fresh cause. In See, show actual new terminal work. In Act, require app Resume for held sends, stop proven late Rig wakes and flag ambiguous activity without killing terminal work. |
| Active goal between turns, missing goal history | Show Working with “Waiting for next goal turn” for one minute from the original gap start, then show one stop if no continuation occurred. An inactive goal adds no delay. When a current read fails, keep the watch warning visible. Restart only a freshly active goal Rig paused that still matches its returned snapshot with no intervening pause event. A simultaneous offline pause can be indistinguishable. |
| Questions during work or at a stop | Keep both causes visible for Rig questions, show the stop only to its owner and require a specific answer or withdrawal for questions and permissions. |
| Permission still open after reconnect | Retain an answer only for a repeat of the same live request in the same daemon. Retire it on resolution, turn end or daemon replacement. |
| Concurrent messages and compaction (S2, S12) | Preserve authors and times, give user instructions priority, batch waiting cards between turns with current context and restore the agreed plan and open items after compaction. |
| Direct reply versus an extra card (S7, S11) | Show the writer the answer in chat, give the pilot one stop card and leave ownership alone. |
| Changing or deleting a pilot (S1, S10) | Ask the user before takeover, move reporters, open cards and unreported parked work up on deletion, skipping the subject itself. |
| Ignored cards versus explicit closure (S3, S10) | Require explicit closure. Before a normal stop try one last turn for open cards, unticked completed-goal steps or still-working descendants, then name leftovers on the stop card. Hold mail for stopped pilots, escalate after two minutes for unreachable pilots and transfer on deletion. |
| Waiting with cards or after Done (S3, S9) | Return unseen cards or stops immediately. Allow unrelated seen cards, refuse waiting on your own unresolved item, wake on the first new result or deadline and tell waiters about Done except idle followers that already saw the result. |
| Quiet or stalled work (S4, S5) | Retain the hour for oldest unread waiting words, 30 minutes idle or three hours running for a pilot alert and another such interval for the user, without turn or concurrency caps. |
| Editing before Read versus an in-flight send | Reserve exact revisions at dispatch and freeze edits until definite refusal. Return abandoned edits to delivery with original text and preserve drafts. |
