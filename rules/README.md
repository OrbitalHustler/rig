# What needs attention?

Step 1, See, watches Rig conversations and accepts Done. It sends nothing.
Core routes each input to one Rig conversation and serializes decisions.
The dashboard and command both use the same view.

## One call

1. Core loads that conversation’s live `Rows` and supplies Unix seconds.
2. `rows.decide(input, now)` applies one fact or an authorized Done request.
3. On `Changed`, Core commits the updated rows with author, cause and previous values. `Unchanged` and `Stale` need no write.
4. `rows.view(now)` derives state, reason, section, goal and watch status. Refresh on changes and time boundaries. A deadline needs no write.

## What Core supplies

Sources below use Codex 0.179.0 types from `codex app-server generate-ts --out DIR`.
Core maps each thread to the same Rig conversation on both paths.

| Input field | Source |
| --- | --- |
| Read.turn.id | First ID in descending `thread/turns/list` with limit 1 and itemsView notLoaded. An empty list means no turns. Codex orders the history and UUIDv7 identifies its latest turn. A revert can return an older ID or empty history. A non-v7 ID makes this conversation unavailable. |
| Read.turn.phase | `status` inProgress gives Running. Any ended turn missing `completedAt` gives Abandoned. Otherwise interrupted gives Interrupted(time), completed gives Completed(time), failed gives Failed(time) or UsageLimited for `error.codexErrorInfo = usageLimitExceeded` |
| Running(need) | `thread/read` status.activeFlags, with waitingOnApproval first, then waitingOnUserInput, otherwise neither |
| Read.goal.status, updated | `thread/goal/get` returns null (clear) or `ThreadGoal.status` and `updatedAt` in seconds |
| Observe(watch) | The listener reports CatchingUp on first connect, NotWatching since the first failed read or disconnect, and Current after that thread’s next successful read |
| Done(turn_id) | Echo the UUID of the stop shown in this conversation’s view |

The [passive listener](listener-design.md) uses the same read on startup, reconnect and change.
One loop reads one snapshot at a time. It delivers goal and watch observations synchronously in order.
Notifications invalidate the affected thread. Their payloads never replace current observations.
If a notification arrives during a read, repeat the read. A failed read leaves the previous snapshot visible with a warning.
A ten-second refresh covers missed notifications. Queued threads keep their place across reconnects. See projects only the latest turn, including for a sleeping conversation.
The listener reports peer changes by PID and process start identity outside the rules.

Only a turn end creates attention. Show the current goal beside the turn, even after Done.
An active goal gives a completed turn one minute for continuation. A usage-limit turn error qualifies for Resume all.
A goal status alone cannot prove a cut. Codex handles [usage errors during a turn](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/ext/goal/src/extension.rs#L429-L456) and can [apply a lower budget immediately](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/state/src/runtime/goals.rs#L1342-L1386).
A same-second change and reversal while disconnected may be invisible.

See keeps one latest snapshot, watch phase and Done receipt per conversation.
No native request IDs, question counts or answers are needed until Act.

## Invariants

- Empty chats stay off the dashboard.
- A running script counts as Working.
- A lost connection preserves the last observed work.
- Reading back a missed finish shows it once.
- A delayed notification only triggers a fresh read.
- A revert forgets Done for the removed turn.
- A fresh running observation corrects a provisional cut on the same ID.
- A timed interruption says Stopped by you.
- A cut without an end time belongs in Resume all.
- A local failure appears in Your turn.
- An unchanged active goal continues across turns.
- A goal without turns stays off the dashboard.
- An active goal gets one minute from the later of its update and turn end.
- Replay never extends the goal deadline.
- A permission or input flag on a running turn says Needs you.
- The terminal answering clears the flag.
- Done applies only to the observed turn.
- A goal change cannot reopen Done.
- Done leaves the dashboard after 24 hours.
- Repeating a fact changes nothing.
- Live news and shuffled readback converge on the same rows.

## Proof

Run from the checkout with Codex 0.179.0 and uv on PATH.

```sh
flock /tmp/rig-heavy.lock systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 nice -n 19 timeout 600 env CARGO_BUILD_JOBS=4 cargo test --locked -p rig-rules -p rig-pages
flock /tmp/rig-heavy.lock systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 nice -n 19 timeout 600 rules/prove
```

The first command includes seeded random lives. The second runs the ignored listener driver in private homes with the scripted lab and real terminal. It first drops replies for one thread on a fake socket, then compares continuous and interrupted observers across three real Codex trials including native revert.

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
