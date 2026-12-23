# What needs attention?

After a night away, the dashboard and command should agree on who needs Mathieu, why, and what can continue by itself. Step 1 observes and accepts Done. Sending comes in step 2, teams and inboxes in step 3.

## One call

`decide(live rows, fact | request, now) → changed rows, reply, actions` is pure. Core serializes decisions, supplies time and stable keys, commits the changes with their author, cause and previous values, then acts in order per conversation. A result comes back as a fact. Step 1 emits no actions. One pure read of the same rows and time returns state, reason and dashboard placement. Only Rig-created or imported conversations participate. Neither loading a chat nor a model summary establishes activity.

| Value | Contents |
| --- | --- |
| Conversation | Rig ID, latest turn, contiguous history position, daemon incarnation, goal snapshot with observation version and gap start, optional wait and independent hold |
| Turn | Empty, Running(id, position, start, last activity), or Ended(id, position, outcome) with Completed(time), Failed(time, reason), Interrupted(time) or Abandoned |
| Hold | User stop, disruption or unknown interruption, keyed to the incident and observed work, surviving acknowledgement until released |
| Attention | Stable cause (conversation and turn or incident, kind and occurrence), one recipient, open or closed with reason and time. Done acknowledges exactly one observed stop or interruption. Native requests use daemon incarnation and request number and retain any answer separately |
| Observation | Core watch generation and phase (catching up, current or stale since a time), separate from work and the saved Pause all switch |
| Fact | Turn start, progress or end, goal observed or cleared, native request opened or resolved, connection lost, catch-up begun or finished, time advanced or later delivery evidence and action results |
| Request | An authorized actor, request ID, exact observed target and operation. Later operations include send, stop, resume, answer, change pilot, wait, edit or close a card, and Pause all |

Later, each conversation reports to the user or one conversation. A wait names one or more triggers (target and last seen stop, user card or deadline). Attention becomes a card with sender, recipient, subject, kind, words, hint and revision. Later is an open note, snooze a visibility deadline. A delivery groups exact card revisions and messages under one Rig ID with evidence of possible dispatch, queueing, entry into a turn or definite refusal. Read means entry, independent of closure. Actions send a batch, answer a native request, interrupt a specific turn or pause/start an observed goal.

## Decisions and checks

- Core supplies ordered history positions and stable turn IDs through the same listener for live and missed work, so replaying A after B can fill missing evidence for A but never replace B or reopen a closed cause.
- Core resumes from the last contiguous position including any unfinished turn, buffers live news through readback and refreshes mutable facts before release, so a missed terminal stop surfaces once even on an unloaded chat and a stale goal notification cannot reverse a newer pause.
- Rules derive Working from a running turn, including scripts and a declared wait, and Asleep only after a normal end with a valid wait, so a reboot preserves sleepers and exposes interrupted work as Cut off.
- A blocking request yields Needs you even mid-turn and an ordinary stop yields Finished, while nonblocking questions leave Working or Asleep intact with a count, so a question never hides ongoing work.
- Place each item once, with open interruptions in Interrupted, deferred items in Snoozed and other user items including Finished in Your turn, otherwise use Working, Asleep or Done (24 hours from closure).
- Done closes only the exact owner’s observed outcome, so a stale click on A cannot hide B and fresh work supersedes Done without reopening A.
- Later, follow reports and waits separately through affected ancestors, descendants, holders and watchers, refusing cycles and dead ends even with a timer, so concurrent reciprocal waits cannot both pass and a broken wait becomes wake news.
- Core checks the automatic gate again before dispatch and recomputes non-text actions from current facts after restart, so a saved intention cannot override a later pause.
- Only listening confirms a turn, so after a lost send reply preserve the text, reconcile the exact Rig ID in queue or history and if absent offer Send again without automatic repetition.
- Catch-up and Pause all block automatic wakes, holds retain incoming work across restart, and Resume all selects only the observed disruptions, so a user stop sends its pilot nothing until “Tell pilot it is over” or a new result after Resume.
- Compare each decision with and without unrelated rows, including replay after restart, requiring identical changes and actions and a running turn, valid wake path, visible or acknowledged interruption or accountable stop for every started conversation.

## Choices to confirm

| Where the accounts differ or leave a gap | Suggested result |
| --- | --- |
| No first turn, old imports, or missing history | Keep empty chats off the dashboard with “No turns yet”, show only the latest imported outcome initially, and flag stale or unavailable evidence separately without guessing a cut. |
| Rig down versus Codex down, terminal Escape versus crash | Keep last known state with “Not watching” until readback. Treat a timed interrupt as Stopped by you, an abandoned turn or usage limit as disruption, and a local error as one stop for its owner. Leave ambiguous cuts unattributed and out of Resume all. |
| Done during a hold, new work after Stop | Done hides the interruption but keeps the hold. New mail or another stop has a fresh cause. In See, show actual new terminal work. In Act, require app Resume for held sends, stop proven late Rig wakes and flag ambiguous activity without killing terminal work. |
| Active goal between turns, missing goal history | Show Working with “Waiting for next goal turn” for one minute from the original gap start, a valid wake deadline that replay never extends, then record one stop if no continuation occurred. Blocked or externally paused goals stop immediately. If past continuation is unknowable, surface uncertainty once. Restart only a freshly active goal Rig paused that still matches its returned snapshot with no intervening pause event. A simultaneous offline pause can be indistinguishable. |
| Questions during work or at a stop | Keep both causes visible, show the stop only to its owner and require a specific answer or withdrawal for questions and permissions. |
| Permission still open after reconnect | Retain an answer only for a repeat of the same live request in the same daemon. Retire it on resolution, turn end or daemon replacement. |
| Concurrent messages and compaction (S2, S12) | Preserve authors and times, give user instructions priority, batch waiting cards between turns with current context and restore the agreed plan and open items after compaction. |
| Direct reply versus an extra card (S7, S11) | Show the writer the answer in chat, give the pilot one stop card and leave ownership alone. |
| Changing or deleting a pilot (S1, S10) | Ask the user before takeover, move reporters, open cards and unreported parked work up on deletion, skipping the subject itself. |
| Ignored cards versus explicit closure (S3, S10) | Require explicit closure. Before a normal stop try one last turn for open cards, unticked completed-goal steps or still-working descendants, then name leftovers on the stop card. Hold mail for stopped pilots, escalate after two minutes for unreachable pilots and transfer on deletion. |
| Waiting with cards or after Done (S3, S9) | Return unseen cards or stops immediately. Allow unrelated seen cards, refuse waiting on your own unresolved item, wake on the first new result or deadline and tell waiters about Done except idle followers that already saw the result. |
| Quiet or stalled work (S4, S5) | Retain the hour for oldest unread waiting words, 30 minutes idle or three hours running for a pilot alert and another such interval for the user, without turn or concurrency caps. |
| Editing before Read versus an in-flight send | Reserve exact revisions at dispatch and freeze edits until definite refusal. Return abandoned edits to delivery with original text and preserve drafts. |
