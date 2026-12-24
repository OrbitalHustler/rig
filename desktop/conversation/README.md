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

Only the client running a private turn received both text deltas. Even full history lacked the unfinished reply. Real streaming needs an attached source. Leave the passive dashboard listener alone.

## 2. The reader

An isolated Vite page supplies ordered examples through [contract.ts](contract.ts). Core will own attribution, order, timestamps and paging. Preserve history with a stale warning on failure. Ignore late pages and details after switching. Only the reading surface is in scope.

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
