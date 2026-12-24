# Conversation foundations

**Step 3. Together, release B.** Messages completes the work on imported pilots and Teams. Verify the installed [message flow](CLI.md#send-a-message) with new test conversations only.

Work autonomously under [the operating rules](../AGENTS.md#iterate-quickly-on-the-personal-beta). Ask Mathieu only about user-visible design decisions. Local Rig deployments, restarts and GitHub pushes are authorized with the backup, verification, rollback and privacy checks there. Stop and report any failed or suspect deployment or push. Never delete user data or stop, move or restart shared Codex or Herdr.

| Piece | Exit check |
| --- | --- |
| 0.1 Provider experiments | Measure terminal coexistence, uncertain delivery, goal pauses, missed turns, shutdown, 50-thread catch-up and workspace permissions. Leave the real reboot to Mathieu. |
| 0.2 Codex lifetime | An active turn survives Core closing, crashing and updating. |
| 0.3 Activation | Start Core with automation held, confirm the desktop can read, then enable automation. Test fresh install, failure and rollback with drafts. |
| 0.4 One writer | The desktop has its own connection. Only Core saves pages. Drafts survive an outage. |
| 0.5 Independent conversations | Chat, journal and Herdr work without a linked page. |
| 0.6 Page history | Save previous text, author and reason. Restore a chosen version. |
| 1 See | A slow conversation leaves the others and page saves responsive. First load is quiet. Done and Undo apply only to the displayed result. |
| 2 Act | Core owns sends, approvals and ambiguous outcomes in schema 11. |
| 3A Together | [Wait and read](WAKE.md) survive interruption. One notice carries the stopped workers, each with its state and last words. |
| 3B Imported pilots | Two imports sharing a folder can [wait independently](WAKE.md). |
| 3B Teams | A stopped conversation reports to its pilot. Show the team in the dashboard. |
| 3B Messages | Send notes to a conversation, its pilot or the user. Deliver pending messages together, with user input first. |
| 4 Chat | Read saved and live conversation turns through the shared paged reader. |

## Ledger

- 2026-12-24. Terminal messages use the shared inbox in schema 19. The [private delivery probe](../experiments/codex/terminal_send.py) covers idle, unloaded, busy, interrupted, paused and goal-driven chats, plus a Core kill after acceptance. Release checks run locally.

- 2026-12-24. Messages on 5a `3a9a501`, schema 15. In two Electron windows an accepted answer clears its question immediately. A removal, refusal or uncertain result brings it back unless another copy is on its way. Verified delayed receipts, grouped retries and the transcript after reopening. In private Codex a new assignment, two replies and one report survived a Core restart. Existing provider queues stay in Codex.
- 2026-12-24. Teams installed and pushed at `a571a79` on the two-window frame `d077a6e`. Verified the backup and all original tables. Three new chats produced one report per level and only the lead needed Done. All 201 desktop cases passed. Nine private outage trials covered reverts.
- 2026-12-24. Teams on `step3b` uses schema 14. A stop keeps its original recipient. The [three-level probe](../experiments/codex/teams.py) exercises nested pilots across two Core kills. Upgrade tests now use the [migration registry](../desktop/src/versions.rs) to build older databases. A wait from version 13 receives the next result once across upgrade and reopen. All 192 desktop tests passed.

- 2026-12-24. Imported pilots installed and pushed at `5257782`. The new test import received one wake. Verified the backup, desktop, Core and unchanged Codex process. Built on Spaces `82af225` and the frame update `102a063`. Use Core directly with an explicit profile. A fork sharing a managed folder cannot collect its parent’s reply. Schema stays at 13.

- 2026-12-24. Together A uses migration 13 on the released frame `ac03701`. A wait and its saved news survive restart. Permission to continue a goal lasts only through uninterrupted observation. After a gap the dashboard offers Continue goal. An unexpired old wait that could still send stops the upgrade. No old waits are imported.
- 2026-12-24. Frame 6a ships the new navigation and workspace layout in migration 12.
- 2026-12-24. Chat shipped at `5622f6f` after Act at `a7e3894`. Use the same paged history for agent reads and the window.

- 2026-12-24. Dashboard integrates the screen through `58b63f2` and removes the desktop sampler. In isolated Electron, 92 conversations with 83 put away yielded no historical alerts and one new turn yielded one result. Checked Done, Undo, lost launches, duplicate names, history, reconnect and return navigation. Migration 11 and sending belong to step 2.
- 2026-12-24. Observer deployed and pushed at `aa536f3`. Schema 10 retained all 92 conversations and links. Real test turns showed Working within 121 and 27 ms, completion within 60 ms and interruption within 14 ms. Only the test chats were archived.

- 2026-12-24. Observer corrections. Integrated the rules delta from `874e705`. A provisional cut can finish during a missed turn. Reproduced stale acknowledgements during shutdown on a private Codex. The observer shares Core’s lock until process exit, including journal work and the last queued click. Keep the three screen changes through `58b63f2` for the next release. Migration 11 is separate.

- 2026-12-24. Step 1 observer. Design reviewed. The [window contract](../desktop/dashboard/contract.ts) is shared with the dashboard. Interleaved reads on one socket isolate a five-second stall. In three private runs at 200 chats, all checked in 236 to 251 ms with no historical alerts. A stalled handshake left saves under 2 ms and shutdown under 1.3 s. Verify the observer on the current screen before switching to the dashboard.

- 2026-12-24. 0.6 installed and pushed at `e5b2c87`. Rehearsed 8 to 9 privately and verified backup, installed page history, unchanged page text, conversations and links. Restored the initial closed state. 0.5 C shipped at `78bff89`.

- 2026-12-24. 0.5 C. B is installed and pushed at `fd2fccd`. New conversations have independent folders and zero or more links. The desktop can start and import without a page. Replayed a B launch and reopened C’s zero, one and two links with B on an isolated profile. Schema stays at 8. B can read waits without a page, so C drops that field.

- 2026-12-24. 0.5 B. A was deployed and pushed at `df84527`. Version 8 keeps membership in `links`. Compared every retained column, membership, name and wait through private migration and reopen. Put-away chats stay folded until requested. Step 1 owns activity-based visibility.

- 2026-12-24. 0.5 A. All conversations, peer navigation, delegation and journal sources use Rig IDs. Keep version 7 and its visibility rule for this release. Verify the version 8 migration on a private copy before release B.

- 2026-12-24. Merged the rules, projection, listener and independent previews through `10e4c38` at `3a989f5`. Checked and pushed. Accepted 0.4 runs at `d56897e`. The 0.5 design check cleared.

- 2026-12-23. 0.4 implemented. The [window](../src/core/list/window.rs) multiplexes reads, saves and change notifications. [Draft recovery](../desktop/drafts.ts) protects unconfirmed edits after about a second. Checked Core loss, rapid reopen, manual first install, backup, rollback, [saved terminal restore](LAUNCHER.md#start-and-check-core) and actionable CLI failures. Schema stays at 7.

- 2026-12-23. 0.4 design cleared. Retain pending text, pause decisions and unresolved copies across restart. Reproduced an offline write and the loss of a stalled draft. Previous release median to a loaded title was 278 ms in seven headless launches.
- 2026-12-23. Merged the rules crate and passive listener through `068cb07`, verified and pushed as `0b81d3c`. The installed release stayed at `16d4db5` after its verified 0.3 rollout.

- 2026-12-23. 0.3. [Interruption tests](../deploy/test_activation.py) cover first install and eight upgrade boundaries. [Real Electron](../deploy/session.test.mjs) verified a vetoed close, a pending edit in both the backup and reopened profile, and an edit kept on rollback. Private waits stayed pending in the trial and delivered once after selection.
- 2026-12-23. 0.3 design. Drain edits and Core, check the backup, then test a disposable profile with a held Core and hidden editor. Discard the entire trial before selecting once. The selected release opens the original database and runs its normal transactional migration. Keep explicit restore for a consented downgrade.
- 2026-12-23. Deployed and pushed through `a60fc01`. Verified the backup, desktop, Core, schema 7 and conversation reads through the same running Codex.
- 2026-12-23. 0.2. A cold start now uses an independent Codex user service. The original turn and reply survived Core quit, SIGKILL and binary replacement in three private trials each. [Repeat the lifetime check](../experiments/codex/lifetime.py).
- 2026-12-23. [0.1](../experiments/codex/README.md) accepted at `c8062e5`. A second terminal pause sends an event even when the same second leaves the goal unchanged. A real reboot remains untested.
- 2026-12-23. Deployed and pushed through `f28d309`. Verified backup integrity, schema 7, healthy desktop and Core, and Pause recovery on the installed build with disposable data.
