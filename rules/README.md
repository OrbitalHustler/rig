# What needs attention?

Step 1, See, watches Rig conversations and accepts Done. It sends nothing.
Core routes each input to one Rig conversation and serializes decisions.
The dashboard and command both use the same view.

## One call

1. Core loads that conversation’s live `Rows` and supplies Unix seconds.
2. Use `rows.observe(id, input, now)` for listener facts and `rows.act(id, history, click, now)` for Window actions. Both use the same row decisions. Save returned journal changes with the causing event.
3. On `Changed`, Core commits the updated rows with author, cause and previous values. `Unchanged` and `Stale` need no write.
4. `rows.view(now)` derives state, reason, section, goal and watch status. Refresh on changes and time boundaries. A deadline needs no write.

## What Core supplies

Sources below use Codex 0.179.0 types from `codex app-server generate-ts --out DIR`.
Core maps each thread to the same Rig conversation on both paths.

| Input field | Source |
| --- | --- |
| Read.turn.id | First ID in descending `thread/turns/list` with limit 1 and itemsView summary. An empty list means no turns. Codex orders the history and UUIDv7 identifies its latest turn. A revert can return an older ID or empty history. A non-v7 ID makes this conversation unavailable. |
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

Only a new turn end creates a stop. Show the current goal beside the turn, even after Done.
An active goal gives a completed turn one minute for continuation. A usage-limit turn error qualifies for Resume all.
A goal status alone cannot prove a cut. Codex handles [usage errors during a turn](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/ext/goal/src/extension.rs#L429-L456) and can [apply a lower budget immediately](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/state/src/runtime/goals.rs#L1342-L1386).
A same-second change and reversal while disconnected may be invisible.

Core saves the optional latest snapshot, the ID of any turn settled at enrollment and the Done receipt. Watch lives in memory and restarts catching up. A missing snapshot means first read. Even an empty read counts. The first read of an already ended turn settles it without a card, journal change or Done time, including after restart or revert. A live turn, native request or goal gap still counts. A running correction or new goal gap on the same turn cancels its historical settlement. A historical interruption still holds new mail for human action.

For a new chat persist its initial empty read before work begins. For an existing or imported chat, start with no saved snapshot. Reconnect always uses the saved rows. The listener comparison starts both observers from the same empty enrollment.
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

## Teams

**Every conversation is running, or will be woken by something that will certainly happen, or somebody who can act has an open card about it.** This covers all outstanding work. Empty and settled chats rejoin on new work.

### What survives restart

| Row | Evidence |
| --- | --- |
| Conversation | Rig ID, reports to user or one pilot, See snapshot and interruption receipt |
| Wait | Declaring turn, targets with last observed stops, named request or deadline, returned goal pause snapshot. First event wins |
| Card | Cause, sender, subject, holder, time, words. Open or closed with reason |
| Attempt | Rig ID, recipient, exact card causes, dispatch and outcome evidence including consuming turn |
| Pause all | One switch |

### One decision

Core serializes facts, authorized requests and deadlines with supplied time. Supply all live rows and the switch every time. Finished conversations with nothing outstanding can be omitted. Include referenced targets and the subject of each request.

1. Reject reporting cycles. Taking over another pilot’s worker requires your yes. Deletion moves reporters, cards and unreported parked work up, skipping each subject. Preserve uncertain attempts.
2. Only the holder closes a card with words. Read means entry into a turn or handoff by `rig read`. Neither Read nor Later closes anything. Permissions require your answer or resolution.
3. Trace waits through targets and holders to running work, deadlines or actionable user cards. Explain and refuse cycles even with clocks, dead ends, user-stopped targets and waits with unseen mail or unresolved cards needed for progress. Return unseen results immediately.
4. Sleep requires a successful declaring turn and a valid wait. Pause active goals first. Restart on wake only if Rig paused a freshly active goal, the returned snapshot matches and no later pause intervened. Recheck paths after every change. Replace satisfied, expired or broken waits with the reason on incoming mail or one wake card, even when busy.
5. User stops and cuts hold mail for user Resume. A user stop leaves existing waits intact. Done closes held mail and tells waiters it is over. Local failures report immediately. Otherwise a continuing goal gets its minute.
6. Before a normal stop with open cards or running workers, give one extra turn listing them. An ordinary reminder card names the candidate turn and list. Report once per worker and stopping turn to its immediate owner. Only deletion moves cards. Both the reminder and the stop name the recipient’s current open cards and running workers through `leftovers`. A stop without an answer wakes the requester. Closing the stop accepts the leftovers.
7. Derive wakes from open mail without an attempt for this holder, including mail to sleepers. Batch between turns with current open count. Follow every obligation to an exit as above. If no path reaches a real exit, show one “Rig lost track of this one” card to the user. Random lives fail on any such card.

One gate checks Pause all, catch-up and eligibility before any automatic action. Closed gates keep taking news and show blocked work under the user’s pause or recovery card. Recompute on release. Core commits each attempt with its causes before dispatch. Never automatically resend text. Unknown or queued delivery goes to the user. A refusal goes to the recipient’s owner. Explicitly resolving the delivery closes its outstanding batch with those words. Late evidence settles only its attempt. Only the latest stopped or cut turn holds a conversation. Done and restart preserve this fact. A new turn, including terminal work, ends the hold.

### Core handoff

Use `Team::decide` for See inputs, closure and Undo. Save returned changes with the causing event. Other mutations and clock advances require `settle(now)` before commit. Supply stable unique Rig message and attempt IDs. Keep the latest turn’s causes, open cards, relevant attempts and outstanding waits together. Use `Team::done` for the receipt and `Team::view` for visibility. A normal stop has just its result closure, including after a revert. Only interruption receipts live on the chat. New mail makes the conversation visible without changing the receipt. The user sees their inbox, native needs and interruptions. Core shows Pause all and recovery while dispatch is blocked.

`due` previews mail. Only dispatch a fresh `claim` once, immediately after committing it. Reconcile every pending attempt through `outcome` before leaving catch-up. Goal actions are derived separately through the same gate. Resolve a due goal action before claiming mail. Record the returned paused snapshot on the declaring wait only. Clear the proof on another pause or an observation gap. Check the full Codex goal before acting since See only carries status and second precision. Refresh after acting.

### After an absence

Read one latest snapshot per conversation. Earlier stops remain in history. Look back only to locate Rig messages by queue `clientUserMessageId` and history `clientId` ([delivery trial](../experiments/codex/delivery.py)). Show answers in the writer’s chat. A writer who owns the stop still gets one stop card. Commit evidence before waking anyone. Replay preserves closures.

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

### Decisions

- **Waiting with cards.** Allow unrelated Read cards. Keep each holder responsible until explicit closure or handoff.
- **Done while held.** Undo within 24 hours restores the prior list without recalling news or waking anyone. Fresh mail shows the interruption again.
- **Message with no promised answer.** Require a named open request or deadline. Closing without replying wakes the waiter with that fact.
- **Unreachable pilot.** Send failure immediately to the pilot’s owner. No elapsed-time escalation.
- **Uncertain goal ownership.** After a gap that could hide another pause in the same second, ask you before restarting.

## Dashboard

For See, use `Dashboard::default()` and `push(id, rows, now, details)` once per bound Codex conversation in tree order, including quiet and put-away chats. Append visible bound Claude names and IDs to `terminal`. For All, use `Rows::dashboard` with put-away filtering off to get the action even on a hidden Done row. Preserve the listing when no dashboard row exists.

Core supplies `Details.history` from the last committed history entry for this conversation. Advance it on every changed read (including excerpt corrections) and receipt, never on an identical read. Echo that ID, the Rig number and turn UUID as strings. Resolve the number and pass the parsed click and current history ID to `act` inside one write transaction. A delayed Done after a cut was corrected and a delayed Undo after a second Done must both fail even if the turn UUID and second match. Undo expires exactly 24 hours after Done.

For teams, settle then call `Team::dashboard(now, details)`. Core sets `Details.put_away` when there is at least one node link and all linked nodes are deleted. Derive it for each projection. Hide quiet delegated results and recent Done rows until a node returns. Show work, waits, pending mail and user attention regardless. Supply each live conversation’s tree order, title, ordered node paths, agent, current line and known start time from the same snapshot. Core supplies string node IDs. The rules stringify conversation and turn IDs and leave unknown times null. Native requests have no known start time.

- The user’s open cards appear once per conversation, alongside any native request or interruption. The primary reason accounts for one need and `mail` lists the others.
- A result follows its actual holder even after reassignment. A delegated result is context under a visible pilot, never an alert. A deleted sender’s open mail remains visible without a link.
- Done targets the current user result or interruption. Undo follows a recent user receipt, even beside a question. Stale rows keep their reason without actions.
- A sleeping conversation has its own section. A wake or reminder awaiting delivery shows as pending.

`ts-rs` reads the same Serde attributes used for JSON. Its default features add four lockfile packages. The integration test compares declarations and a typed, serialized example against `desktop/dashboard/generated.ts`. Use the same derives and fixture check when the reader’s Rust type exists. See the [preview instructions](../desktop/dashboard/README.md).

### Questions and command delivery

A question is an open user card keyed by its Rig message number. Apply the selected answers in one transaction and settle once. Each successful answer closes the question and links one new card. A prior withdrawal refuses just that answer. Keep withdrawn drafts available for copying. Only the asking conversation can withdraw. Later leaves the card open and carries no deadline.

Use a fresh shared attempt number for `read_mail`. Save its exact reply with the command receipt so replay returns the original list. Include the caller’s own open questions separately. Handing over the inbox is delivery, even without a provider turn. Open mail can be read again. Only the provider turn receives the reminder to check the list. The command returns the work itself. Edit takes an unclaimed user message out of both dispatch and command read. Put back the original on cancel, disconnect or restart. A claim or command receipt wins against a later edit even after handoff. Retain those attempts with open cards.

While a turn runs, claim answers together for Now against that turn. Notes still wait. Keep the normal pause, hold and catch-up gates. A command can see an answer already in flight. It cannot recall the text. Preserve the provider attempt for reconciliation. A later failure must never dispose of mail handed over by command.
