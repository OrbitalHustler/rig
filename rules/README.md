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
A ten-second refresh repairs missed notifications. Test notification delivery separately with refresh disabled. Queued threads keep their place across reconnects. See projects only the latest turn, including for a sleeping conversation.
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

## Teams proposal

**Every conversation is running, or will be woken by something that will certainly happen, or somebody who can act has an open card about it.** This covers all outstanding work. Empty and settled chats rejoin on new work.

### What survives restart

| Row | Evidence |
| --- | --- |
| Conversation | Rig ID, reports to user or one pilot, See snapshot, reconciled turn ID, any interruption and Rig goal pause evidence |
| Wait | Declaring turn, targets with last observed stops, named request or deadline. First event wins |
| Card | Cause, sender, subject, holder, time, words. Open with optional Later note or closed with reason |
| Attempt | Rig ID, recipient, purpose, exact causes, dispatch and outcome evidence including consuming turn |
| Pause all | One switch |

### One decision

Core serializes facts, authorized requests and deadlines with supplied time. From old and new endpoints follow live reports, waits, cards and attempts both ways to exhaustion. Include the switch. Global changes visit all components. Compare each component’s changes and actions by cause against a full run.

1. Reject reporting cycles. Taking over another pilot’s worker requires your yes. Deletion moves reporters, cards and unreported parked work up, skipping each subject. Preserve uncertain attempts.
2. Only the holder closes a card with words. Read means entry into a turn. Neither Read nor Later closes anything. Permissions require your answer or resolution.
3. Trace waits through targets and holders to running work, deadlines or actionable user cards. Explain and refuse cycles even with clocks, dead ends, user-stopped targets and waits with unseen mail or unresolved cards needed for progress. Return unseen results immediately.
4. Sleep requires a successful declaring turn and a valid wait. Pause active goals first. Restart on wake only if Rig paused a freshly active goal, the returned snapshot matches and no later pause intervened. Recheck paths after every change. Replace satisfied, expired or broken waits with the reason on incoming mail or one wake card, even when busy.
5. User stops and cuts hold mail for user Resume. A user stop leaves existing waits intact. Only “Tell pilot it is over” reports that stop. Local failures report immediately. Otherwise a continuing goal gets its minute.
6. Before a normal stop with open cards or running workers, give one extra turn listing them. Its attempt links back to the candidate stop. Report once per worker and stopping turn to its immediate owner. Transfer only still-open causes listed in that check under the report. New mail stays with its recipient.
7. Derive wakes from open mail without an attempt for this holder, including mail to sleepers. Batch between turns with current open count. Follow every obligation to an exit as above. Expose uncovered paths to the user and fail the test.

One gate checks Pause all, catch-up and eligibility before any automatic action. Closed gates keep taking news and show blocked work under the user’s pause or recovery card. Recompute on release. Core commits each attempt with its causes before dispatch. Never automatically repeat an action that might have arrived. Unknown, refused or idle queued deliveries offer user review. Late evidence settles only its attempt. A hold survives Done and restart. If history proves a late Rig wake started the turn, interrupt it through the gate and show Interrupted again without waking the pilot. Flag ambiguous activity and leave terminal work alone.

### After an absence

Across the affected component, read ordered turn headers from the saved boundary including unfinished turns. Match Rig IDs to queue `clientUserMessageId` and history `clientId` ([delivery trial](../experiments/codex/delivery.py)). Only history identifies which of three missed turns consumed a message. Show its answer in the writer’s chat, using the next finish after a cut. Even a writer who owns the stop gets only one stop card. Commit missed results, evidence and boundary together before waking anyone. Replay preserves closures. The current goal cannot establish past continuations.

### Scenarios

- S1 Read a running worker, then send, wait and adopt it without interrupting.
- S2 Worker reports mid-turn, then both replies retain author and time with user instructions first.
- S3 Worker stops, pilot ignores its result twice, then the pilot’s owner sees the leftover.
- S4 Ask the user while working, then keep the question visible through sleep. Native permissions also go straight to the user.
- S5 A stuck script stays Working, then a usage cut goes to Interrupted.
- S6 Reboot cuts four turns, then Resume all skips prior user stops and sleepers.
- S7 Message a deep worker, then read its answer without taking ownership.
- S8 Two helpers follow one result, then each reports to its own owner.
- S9 Three results race a deadline, then one wake carries all available news.
- S10 Stop a pilot, then hold its mail. Delete it, then transfer responsibility.
- S11 Ask a worker directly, then the pilot gets only its eventual stop.
- S12 Two notes arrive during work, then one batch restores times, context and open cards after compaction.
- S13 Twenty conversations form five groups, then groups needing you come first.

### Choices for Mathieu

- **Waiting with cards.** Allow unrelated Read cards. Keep each holder responsible until explicit closure or handoff.
- **Done while held.** Keep the interruption open while mail or waiters depend on it. Otherwise Done can hide it. Fresh mail shows it again.
- **Message with no promised answer.** Require a named open request or deadline. Closing without replying wakes the waiter with that fact.
- **Missed goal history or reverted boundary.** Show one review card with the affected range when stops cannot be distinguished. Preserve known deliveries and never replay them.
- **Unreachable pilot.** Surface delivery failure immediately. No elapsed-time escalation.
- **Uncertain goal ownership.** After a gap that could hide another pause in the same second, ask you before restarting.
