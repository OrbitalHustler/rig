# Reading a conversation

## 1. What Codex 0.179.0 gives us

Generated app-server types, including experimental fields. `thread/turns/list` pages newest first by cursor. Turns carry ID, status, optional error and nullable Unix seconds. Items have IDs and optional millisecond times. ★ marks a form missing from the mockup.

| Item and recorded fields                                                                       | Show                                                                                                               |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| userMessage · clientId, ordered content                                                        | Right bubble. Keep text, skill and mention order. Only Rig records establish another sender or recipient.          |
| agentMessage · text, optional phase, delivery, moderation                                      | Left Markdown, including commentary. Render supplied text. No question controls.                                   |
| commandExecution · command, cwd, actions, status, output, exit, duration                       | One step per invocation. Group consecutive simple reads. Keep compound commands intact. Count only known outcomes. |
| fileChange · paths, kinds, diffs, status                                                       | One patch step with file list and diff. Distinguish declined from failed.                                          |
| webSearch · query, action, results                                                             | Search step with available results.                                                                                |
| mcpToolCall, dynamicToolCall, functionCallOutput · names, arguments or output, result or error | ★ Named tool step with available details.                                                                          |
| collabAgentToolCall, subAgentActivity · activity, thread references                            | ★ Agent step. Link only resolved peers.                                                                            |
| reasoning · summary and content                                                                | ★ Show supplied summary only, otherwise a quiet thinking step.                                                     |
| hookPrompt, plan, sleep · fragments, text, duration                                            | ★ Small work steps. No plan panel.                                                                                 |
| enteredReviewMode, exitedReviewMode, contextCompaction                                         | ★ Inline review or compaction divider.                                                                             |
| imageView, imageGeneration, message image                                                      | ★ Sized attachment or unavailable label. Only show media supplied by Core. No path or URL fetches.                 |
| Turn error, failed or interrupted status                                                       | ★ Keep partial work. End with error, stopped or cut off using See’s completion evidence.                           |

**History.** In private Codex, full history showed all three commands. Summary had none as items. Experimental `thread/items/list` for one turn deferred successful outputs. `thread/items/read` recovered them by ID. Failures can arrive inline. Use deferred reads for heavy turns.

**Live.** `item/started` and `item/completed` carry items. Between them expect text, plan, reasoning and output deltas, patch updates or MCP progress. Treat retry errors as temporary. Core updates by thread, turn and item ID. Replace provisional text on completion. Reread after disconnect or turn end since `turn/completed` can contain only summary.

The private Codex trial delivered both text deltas to a joined reader before the reply appeared in history. Chat subscribes once per running turn while open. A failed or ended subscription falls back to reading completed messages each second during work. Journal, fold, switch or disconnect cancels the subscription. The dashboard stays passive. See the [terminal interrupt window](../../docs/PLAN.md#beta-follow-ups).

## 2. The reader

An isolated Vite page supplies ordered examples through [contract.ts](contract.ts). Core owns attribution, order, timestamps and paging in the desktop. Preserve history with a stale warning on failure. Ignore late pages and details after switching. Only the reading surface is in scope.

- **Conversation** holds the dashboard badge, name, age and reason above the log. **Run** gives consecutive messages from one voice a sticky badge. Show a peer’s linked name once and label outgoing recipients. Skip repeated ages within a run. Give exact local times and zones in tips.
- **Message** resolves explicit Rig links by ID. Even silent peers supply their own badge and state. Desktop edits Markdown in CodeMirror. Reuse the repository’s `marked` lexer with React elements and inert raw HTML. Stream into the same keyed message.
- **Work** folds adjacent steps in place, including trailing work. Show counts, red failures and the running command. Expand to a list, then detail in the same 290 px box. Above eight steps offer Commands, Changes and Failed filters. Start with the last 40 lines. Offer earlier lines, previous, next and back. Preserve list position and toggle height on screen wherever space permits.
- **Log** borrows layout timing from `chat.tsx` and turn keys from `turns.tsx`. Eventually replace their history pane and message-only projection. Leave both untouched. Open at the end. Follow until the reader scrolls up. Preserve the first visible item and pixel offset through prepends, updates and completion. Latest resumes following.

## Preview and checks

Open `/conversation/` on the desktop Vite server. The default example writes the final message. Add `?scene=sample` to inspect the preceding work, `?scene=long` for 2,000 turns, `?scene=commands` for 500 commands or `?scene=extras` for unavailable output and a cut. All history is synthetic. Only the preview imports fixtures.

Run `RUNS=3 RIG_CHROMIUM=/usr/sbin/chromium node desktop/conversation/check.mjs`. Playwright builds the isolated page, checks navigation, reading position, work details, focus and failure states, and writes screenshots to `artifacts/conversation/`. Compare the mockup’s #pilot and #move at 1440 × 1000 and 760 × 1000.

Median of three runs in headless Chromium at 1440 × 1000 on this machine. Times in milliseconds. Ready includes fonts and two animation frames at the end of the log. Scroll measures 60 frame intervals during scripted scrolling, including an earlier page for the paged case and the expanded step list for commands.

| Example                                   | First contentful paint | Ready | Scroll frame p95 |
| ----------------------------------------- | ---------------------: | ----: | ---------------: |
| All 2,000 turns mounted (comparison only) |                  1,068 | 1,661 |             26.3 |
| 2,000 turns in pages of 24                |                    120 |   146 |             16.9 |
| One turn with 500 commands                |                     84 |   108 |             16.9 |

The reader keeps earlier pages mounted. A separate walk to the beginning preserved the anchor within 0.44 px. After the first prepend, the remaining 82 batches took up to 204 ms each (172 ms p95). These local measurements exclude Core and provider latency.

## Reading saved work

A reader asks Core for one Rig conversation. Core resolves its authorized Codex home and thread and supplies recorded correspondences. The reader beside the listener uses a separate passive Client with the existing budget and experimental handshake. Saved reads never resume the conversation.

- Ask thread/turns/list for the newest 12 without items. Pass its opaque cursor back for older pages. Reverse each page for display. For each turn walk thread/items/list in ascending pages of 64 with images and successful command and MCP output deferred. A private probe recovered a deferred command with thread/items/read. Some other output arrives inline. Discard it. Keep IDs, recorded milliseconds, supplied text, status and short labels. Use See's turn evidence for a timed stop versus a cut. Check a compaction, a crash and a 500-command turn for order and loss against full history and visible terminal markers.
- Fetch one detail by thread, turn and item, checking the returned identity before showing output. Missing, malformed, interrupted or oversized reads fail the request. Never return a shortened page as complete. Keep pages and cursors scoped to the selected thread in Core. On refresh replace the window, never combine revisions known to differ. Test wrong IDs and a failed page. No URLs or local paths are opened.
- Rig supplies exact per-thread turn and item correspondences for peers. Text and names never prove authorship. Unmatched messages stay ordinary. Test an imitation and a real match. Shared wire types in rules generate TypeScript as for the dashboard. Preview-only attempts, cards and streaming flags remain outside saved history. Compare the same synthetic transcript in Chromium and the private terminal. Preview data never includes real chats.

### Private proof

Open `/conversation/?scene=private` to read the two north pier turns captured from the private terminal. The preview uses the saved ID pairs to show the recorded detail. The command belongs to the step heading. Its output alone appears below.

Run `rules/prove history` under the build lock. Add `--update` to refresh just that synthetic capture. Run `RIG_UPDATE_HISTORY=1 cargo test -p rig-rules --test history` to regenerate TypeScript.

The lab uses the real 0.179.0 daemon and terminal with local scripted replies. It checks message text, command status and order against full readback, and selected visible markers against the terminal. The 500 commands really run. The second scenario imports synthetic saved events into a fresh private Codex for plan, hook, review boundaries, image generation, function output, dynamic tool, MCP, collaboration and subagent activity. It checks readback of those records without invoking the services. The terminal folds work and does not display every saved field.

The reader takes no ownership of the live listener or CLI range export. Core must discard the view on a changed binding or revision and retain the last readable page on a failed refresh. The header checks detect observed changes, not an atomic snapshot. Only summaries of reasoning are exposed. Images stay labelled until Core supplies safe bytes.


### Desktop proof

After `mise run desktop-build`, use the private probe environment described in [Codex experiments](../../experiments/codex/README.md). Run one at a time from the repository root with Python 3.14 and Codex 0.179.0.

```sh
artifacts/codex-probe-env/bin/python -Bu experiments/codex/talk.py
artifacts/codex-probe-env/bin/python -Bu experiments/codex/talk_window.py
```

The first trial checks an admitted window against a scripted model, including idle, an interrupted turn with an active goal and a daemon restart. It deliberately interrupts within 25 ms of each of 200 joins and verifies the matching completion. The second times ten warm opens from click to painted final text in Electron. It generates 1,999 synthetic turns, runs 500 commands in the last turn and opens the last command’s output.
