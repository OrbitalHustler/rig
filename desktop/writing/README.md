# Writing in a conversation

**At the foot of Chat.** Enter sends when idle and queues during a running turn. Queued messages from you and other conversations join the next step after tool calls finish. If you interrupt, Rig starts a new turn with the messages already waiting. A later arrival cannot restart a stopped turn. Timers and team reports still wait for idle. Ctrl+Enter or Command+Enter sends immediately on supported providers. Shift+Enter inserts a newline. Send now on a waiting message claims that exact revision in the provider attempt transaction, preserving the sender and the current draft. A missing history item after acknowledgement stays in Checking while the turn runs. Reconciliation after the turn can still surface an uncertain delivery. The context meter uses the latest provider token event for this session. Keep drafts and reading position per Rig conversation. Paste an image into Chat or the node starter. Click × to remove it. Clicking the thumbnail copies the PNG to the clipboard.

### Screenshot lifetime

The draft holds an opaque reference to a private PNG under the profile’s `screenshots/` directory. Each paste has a fresh random ID and a SHA-256 digest. Rig sends inline PNG bytes, checks the digest in queue receipts, and verifies the client ID, caption and ordered image references in Codex history. The reader makes a thumbnail from Codex history.

At startup and hourly, the desktop removes staged copies confirmed in history. Drafts and waiting, pending or queued sends keep their files. Other unreferenced copies, including failed attempts, expire after seven days. Deleting a staging file does not erase the provider transcript.

### Three actions

Private Codex 0.179.0 probes, generated v2 types and [delivery trials](../../experiments/codex/README.md).

- **Now.** Join running work via `thread/resume` without setting overrides. Use `turn/steer(expectedTurnId)`. Codex rejected a stale ID. Keep the words, never fall through. Idle uses `turn/start`, which may steer if a terminal wins the race. Resume unloaded threads only for explicit work, warning that goals can restart.
- **When it has time.** For Act use `thread/queue/add`. Loaded idle ran immediately, busy waited for another turn. Unloaded waited for resume. After Stop the queue survived restart. Show “Waiting for you” until a new turn or Resume. In the private 0.179.0 trial, after interruption with two queued messages, `thread/queue/delete(threadId, queuedSubmissionId)` returned `deleted: true` for one and left the other in place. Now started a turn and the remaining message followed automatically. Adding another deferred message left both waiting. For Remove, Core maps the displayed attempt to the exact `queuedSubmission.id`, marks removal pending, then confirms deletion or rereads on a lost or negative reply. Codex can start a queued ID via `thread/queue/start` when idle. Editable Rig inbox cards come with Together.
- **Stop.** Send `turn/interrupt(threadId, turnId)`. Show “Stopping…” then the observed outcome. An old ID failed. A natural finish stays finished. On loss say “Stop unconfirmed” and reread. Stop leaves drafts and queue intact. Offer Resume after any stop by the user or cut, even without queued work. Leave the goal alone. On a private 0.179.0 server with scripted local replies, an active goal automatically began another turn. A second client joined and interrupted that turn. Polling turns and goal every second for 120 seconds showed the same interrupted turn and an active goal throughout. No further turn began.

### One bubble per attempt

On the latest turn, Core returns delivered text until the transcript can show it. A new confirmed message on the same turn triggers a read. Only a matching client ID and text replace the bubble. A failed read leaves the words visible. A fresh queue match after an unconfirmed removal makes Remove available again.

Share the window close drain in desktop/writing/session.ts. Core commits target, mode, text and fresh `clientUserMessageId` before dispatch. Clear only the submitted draft after durable handoff. Preserve newer typing separately.

| Evidence | Show |
| --- | --- |
| Failed before dispatch or proven refusal | Not sent · reason, recoverable text |
| Dispatched, even with a steer receipt | Sending… |
| Matching `clientUserMessageId` in queuedSubmission or thread/queue/list | Queued |
| Live or historical `userMessage.clientId` | Ordinary message replaces bubble, wins over late queue evidence |
| Lost outcome or ended turn without evidence | Checking… until queue and history readback completes. If absent, “This may not have arrived” and Send again |

The transcript holds each attempt at send time. Use original order for ties. Late evidence updates that entry in place. Deferred messages join the new turn on delivery. Core checks beyond visible turns. An accepted steer vanished on interrupt. Reusing IDs duplicated 40/40 trials. Never auto-repeat. Recheck before explicit retry, warn of duplicates and use a new ID. A failed local save after acceptance adds a warning without reversing delivery.

### Permission and contract

Above the field show each `item/commandExecution/requestApproval` from the joined thread. Separate reason, environment, cwd, network host/protocol and extra permissions from the full selectable command. Wrap all lines, expose invisible controls, never substitute parsed actions. Buttons follow the details. Allow once uses offered `accept`. Deny uses `decline`. Twice it worked despite omission from availableDecisions, blocked execution and let the turn continue. Cancel interrupted. Unsupported kinds, incomplete commands and other approval types go to the terminal.

Extend ReaderProps with draft, attempts (ID, text, mode, state, warning), turn, watch and requests. Scope callbacks to Rig ID. Serialize edits and sends per conversation, retry by attempt, stop by turn, decide by request key. Only the verified Window may decide. Core binds each key to daemon PID/start, request ID, thread, turn, item, optional approvalId and exact payload. Commit one choice while live before answering. A fresh message needs a loaded draft and an available Core. Core reads the joined turn before sending. Only actions on a displayed turn, attempt or permission require a current observation. Keep submissions serialized. Retire on serverRequest/resolved without assuming who answered. Replay only on identical pending reissue. Key buttons by target. Test held clicks, terminal resolution, restart, concurrent prompts and late replies at both widths.

### Try the conversation preview

Open `/conversation/?scene=write` on desktop Vite. Try Now, then When it has time. Stop while Queued, then Resume. Use `?scene=cut` for Resume without queued work, `?scene=permission` for two commands, `?scene=controls` for a long command with an invisible character, `?scene=uncertain` for a lost reply or `?scene=refused` for a refusal. Type another draft while the first message is sending. Reload to reset a scene.

These examples run entirely in memory with scripted replies. Following a conversation link and returning keeps the draft and reading position. The renderer takes a controlled draft and delivery snapshots. The host must apply edits immediately, keep a submitted draft until durable handoff, publish pending actions synchronously and reconcile replies by ID. No real command runs here.

Run `RIG_CHROMIUM=/usr/sbin/chromium node desktop/conversation/check.mjs` to exercise writing and reading at 1440 and 760 pixels.


### Desktop

The Act bridge takes a Rig UUID and a [request generated from Rust](../src/conversations/codex/messaging/act/window.rs). Regenerate with `RIG_UPDATE_ACT=1 cargo test -p rig-pages --lib generated_act_contract`. A dashboard notification prompts a fresh read. Inspect joins a waiting approval once per change to this chat. Change identifies the conversation state used by Stop, Resume and Send again. New text carries only client ID and mode. Core chooses start or steer when claiming the text.

One editor per conversation keeps local changes across panel closes. Both windows share the editor, which reads its initial text once. Later reads never replace what is in the field. Saves and sends run in order on one connection. Core clears the saved draft in the same transaction as a new claim. A replay leaves newer words alone. Read with a client ID asks whether Core claimed that send, even after the attempt disappeared from the panel. Applied means claimed, including a delivery still in doubt. Missing or rejected restores the submitted words above any new typing. Unconfirmed keeps the words pending and blocks close until checked. Never repeat a submission to learn its outcome. Dashboard issues use decimal conversation numbers and attempt IDs, independent of the current turn.
