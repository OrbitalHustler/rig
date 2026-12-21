# Rig roadmap

The [vision](VISION.md) and [linked conversation design](CONVERSATIONS.md) describe the product. This roadmap sets the order of work. Mark a capability complete only after verifying it. The current demo uses dummy data.

## First beta

Build the [desktop architecture](ARCHITECTURE.md#desktop-beta-decision) with project-pinned Electron, React, TypeScript, Vite and CodeMirror 6. Electron launches a Rust executable that owns SQLite and communicates over standard input and output. Keep the desktop usable offline without a separately installed service.

Try one real morning of work with the local outliner. Use the Workspace mockup as the reference, including its compact tree, tabs and collapsible right panel. Start with a single Markdown editor. Add the panel when it has useful context to show, such as a heading outline. The release test is simple. Capture a thought, organize it, switch away, then find it tomorrow with the latest text intact.

Build [the first increment](#first-increment) before adding navigation polish. For the first personal beta, add page tabs, title search, a way to move a page, undoable deletion and restoration of the open workspace. A single move command can precede drag and drop. Defer split views, provider integration, automatic helpers and advanced Markdown until the basic loop works. The experiments below can proceed independently.

## Explore the experience

- [ ] Iterate on the tree, tabs and Markdown page. Compare inline creation and renaming, live Markdown rendering and the placement of conversation controls. Try a long note and a collapsed branch containing an agent that needs attention.
- [ ] Try [delegating a sentence](PAGES.md#from-a-sentence-to-a-side-conversation). Compare an icon, a live link and a card for the same side conversation. Let the title evolve while the reader edits. Verify that a custom label stays put.
- [ ] Preview the real Herdr App desktop sidebar in isolation. Mix ordinary and Rig Spaces. Demonstrate a group rising on a question from a deep descendant, staying together when collapsed and disappearing after its last relevant agent leaves.
- [ ] Mock a quick reply, a background conversation with no terminal and a one-click jump to an attached terminal. Right-click a message to investigate it. Try adding a journal keeper to an existing conversation and inspecting its last run.
- [ ] Try a [coordinator with two helpers](CONVERSATIONS.md#see-what-a-conversation-is-producing). Open a preview from the page while its author keeps working. Change the activity text and check that the result stays easy to find after the helper stops.

## Before choosing the integration

Run small, isolated experiments. Record the tested version, setup, evidence and limitations in the [architecture map](ARCHITECTURE.md). Keep live provider use opt-in. A missing provider capability need not hold up the independent outliner.

- [ ] Compare Codex's shared daemon, a dedicated app server and a native terminal session. Test identity, event delivery, approvals, queuing while busy, reading replies, reconnecting, resuming and attaching a terminal. Check what survives closing the window, client or server separately.
- [ ] Test Claude Code against the same user actions. Identify which features can be offered per provider. Check whether background conversations appear elsewhere.
- [ ] Try a disposable fork from a known point. Check context fidelity, isolation, permissions, cost, cleanup and whether the original continues unaffected. Compare with reading events since the last observation. Test selective memory without destroying history.
- [ ] Compare a [disposable title check](CONVERSATIONS.md#let-a-conversation-maintain-its-title) with a small excerpt of recent activity. Test a quiet period, a final turn, a manual rename during an update and a stale result.

## 1. A local desktop outliner

Build something useful with Herdr closed and no provider account. Open Rig from its own icon into a dedicated window with internal tabs, separate from Brave. Keep a compact tree on the left and an uncluttered Markdown page on the right. Every node, including a parent, has its own editable name and content. Multiple roots, duplicate names and empty notes are ordinary. Creating a node never requires a repository, worktree or task classification.

### First increment

Start with the smallest working loop. Get feedback on it before expanding the tree or adding tabs.

- [x] Provide one development command that builds and opens a dedicated Linux window. Use the project's Electron dependency and lockfiles. Document how to select an isolated data directory and reopen it.
- [x] Show a compact page list, create and select pages, rename inline and edit plain Markdown in CodeMirror. Store title and body in SQLite under a stable page ID. Autosave as the user types.
- [x] Verify two pages retain their own edits across switching and restart. Force a failed save, keep the draft visible and retry successfully. Confirm normal close leaves no Rust process behind. Inspect the running UI and provide a screenshot and launch instructions.

### Finish the tree and persistence checks

- [x] Launch a dedicated desktop window with its own identity. From an empty state, create two roots and a child, rename them, expand and collapse branches, select any node and edit Markdown. Make keyboard focus, selection and hover distinct. Include a quick way to add a sibling or child.
- [x] Autosave locally as you type. Make pending, saved and failed writes distinguishable. Preserve unsaved edits on failure and offer retry. Switch rapidly between two same-named nodes, close immediately after typing, then reopen and verify each retained exactly its own text, name and position.
- [x] Provide an isolated development profile and repeatable checks using temporary storage. Verify simultaneous independent profiles, restart and a forced save failure. Inspect screenshots of empty, populated and narrow layouts. Exercise the actual desktop launch and persistence path separately from headless Chromium UI tests.

### Beta follow-ups

- [ ] Fresh terminal launch assumes the profile stays in place from dispatch until the helper opens it. Before supporting profile moves during launch, verify that swapping in a copy with the same pending attachment cannot start a terminal for that copy.

- [ ] The journal reads all stored entries in one reply. Revisit near the 8 MiB storage response cap. Verify older entries and source jumps remain reachable with paginated reads.
- [ ] A settings write that fails or times out during exit can leave the old setting active. Revisit before unattended use. Simulate a failed Pause on close and verify the user can see and resolve it before exit.

- [ ] Usage reads only the last 8 MiB of the verified rollout. Revisit if large tool results hide measurements. Verify bounded retrieval behind a large result while still rejecting an incomplete tail.
- [ ] A page reads all linked entries and outgoing link IDs in one bounded reply. Revisit if large collections approach 8 MiB. Page the incoming entries separately and verify the oldest entry remains reachable and removable without losing outbound selections.

- [ ] Desktop notification confirmation rechecks full history and the profile conversation list with a three second, 8 MiB limit per read. Revisit if large histories or profiles prevent registration. Verify the exact assignment and both bindings still match under load before submitting.
- [ ] [Delegation](CLI.md#delegate-on-the-same-page) shows only the last saved confirmed client ID per same-page pair and direction. Revisit if overlapping assignments need separate navigation. Verify both receipts remain independently accessible without replay.

- [ ] Saved watch inspection reads the entire profile through wake list. A malformed record or a list exceeding three seconds or 8 MiB makes the snapshot unavailable. Revisit when retained history interferes with inspection. Verify bounded access to a late match and distinguish incomplete results from absence.

- [ ] [Wait supervision](WAKE.md#supervise-a-disposable-profile-on-linux) starts on installed desktop launch. Before unattended use, verify logout and crash recovery with a disposable user manager and confirm one notice after restart.

- [ ] The [wait executor](WAKE.md) scans retained waits and checks pending work serially. Revisit if slow reads or profile growth delay short waits. Verify a healthy assignment still gets its notice before deadline during a stalled read on another worker.

- [ ] Desktop send recovery can show uncertainty after a crash before dispatch or a failed cleanup after acceptance. Revisit if Codex offers authoritative submission lookup. Verify both cases resolve without another queue add.

- [ ] The Herdr preview groups consecutive Spaces on a page to preserve manual moves and leaves checkout families intact. If users need one header across intervening spaces, verify drag destinations and keyboard selection against native order before combining runs.

- [ ] A [wake](WAKE.md) can remain uncertain after a crash between exclusive claim and queue submission. Revisit when Codex offers authoritative idempotent submission. Verify recovery after both pre-add death and lost acceptance produces exactly one notice.

- [ ] Managed directories are profile relative. Native sessions still have absolute working directories. Revisit a general migration tool only if another move is needed. Verify an offline turn in the new folder with the old path absent.

- [ ] Before supporting [profile moves or restores](LAUNCHER.md), check wake delivery, automatic journal publication and draft recovery together. Verify that replacing a profile cannot redirect a write, repeat a notification or expose a draft in another conversation. Reopen sooner if normal Rig use can cause a replacement.

- [ ] The Codex picker scans up to 100 pages of 100 entries within the foreground daemon budget. Revisit when a large home stalls or fails to load. Verify incremental search can find a late match while earlier pages stay usable and incomplete results are clearly marked.

- [ ] Codex guidance uses the CLI path at thread creation. Revisit if moving a build or resuming a cold thread loses discovery. Verify the first command after native resume finds the current executable without editing user files.

- [ ] Activity checks run in conversation order with a shared time limit. Revisit if several slow threads regularly leave later workers Unavailable. Verify healthy workers near the end update within bounded time while early reads stall and editing continues.

- [ ] The desktop polls full pages and all conversation summaries every second while idle. Revisit if large profiles slow saves or consume noticeable idle CPU. Verify lower idle cost while external creations and bindings still appear during a failed save.

- [ ] [CLI history](CLI.md) reads a complete Codex thread within the adapter’s 4 MiB message limit. Revisit when a working conversation exceeds it. Verify paged reads recover the requested client ID and answer across page boundaries without waking a cold thread.

- [ ] Codex requires the default shared daemon and uses a thread ID terminal title to detect native switches. Revisit if this obscures tabs or an upgrade changes the title. Verify both focus and sidebar reject a switched thread while a normal client stays identifiable.
- [ ] A lost Codex creation reply can leave an unbound row. Revisit when the daemon offers a reliable creation token. Drop the reply and recover exactly one original thread without trusting its mutable name.

- [ ] The optional sidebar can omit restored Codex clients because Core shows only shell arguments. Revisit if needed for navigation. Verify decoration with independent live evidence while rejecting switched and unrelated clients.
- [ ] Stock Herdr App names are snapshots on space creation. Existing spaces can retain an earlier title after rename or detach. If this makes conversations hard to find, test an explicit refresh that preserves personal labels and never selects a terminal by name.

Record shortcuts taken in working slices here. Use one checkbox per concrete limitation with its revisit trigger and completion check. Remove resolved items after verification. The [friction log](FRICTION.md) captures observations from use.

- [ ] Local conversation actions temporarily pause editing and navigation through the shared Workspace drain. Revisit if waits disrupt writing. Verify an unrelated page can save and switch during stalled discovery without replaying a launch.
- [ ] A lost Herdr creation reply with no helper evidence leaves Check as the only automatic recovery. Revisit if a user gets stuck. Require proof of non-execution or safe supersession before permitting another terminal and exercise a delayed first request.
- [ ] Markdown history stays in memory for every visited page until exit, including closed tabs and deleted pages. Revisit if long sessions use too much memory. Measure retained state across many large notes and verify that reopening still restores each page's selection, scroll and undo history.
- [ ] The tree loads every body at startup. Revisit when opening a large collection slows down. Verify that opening and switching pages fetch only the selected body while retaining pending edits.
- [ ] Under `mise run desktop`, use window close after a save veto and retry. A second Ctrl+C can terminate the task. [Direct launch](LAUNCHER.md#running-from-the-checkout) supports repeated interrupts. Revisit if mise changes signal handling. Verify both the fresh edit and layout survive a second terminal interrupt under the task runner.
- [ ] Deep branches stop indenting at 32% of the sidebar to keep titles and controls visible. Revisit when adjacent levels become hard to tell apart. Verify that six nested levels remain distinguishable and editable in a narrow window.
- [ ] Undo retains deleted pages in SQLite indefinitely. Revisit when storage growth or permanent removal matters. Verify that clearing deleted history only removes intended subtrees and keeps the surviving order intact.

### Complete the daily workflow

- [x] Reorder and reparent with drag and drop and keyboard commands. Prevent cycles. Support contextual actions, subtree deletion with undo and predictable focus after deletion.
- [x] Add tabs, middle-click to open, back and forward, and quick search. Restore tabs, selection and expanded branches after restart. A rename or move keeps the same page open. Verify deletion and undo with descendants open in tabs.
- [ ] Try a real morning of work. Record [friction](FRICTION.md) and verify that capturing a thought takes only a few keystrokes.

Keep live Herdr App settings untouched. Keep the old chat off the desktop startup path. Retire it separately when the desktop replacement is usable.

## Local delivery and background waits

- [ ] After Herdr App updates, periodically review upstream `sheet-side` changes against [Rig’s sidebar](../desktop/sidebar/README.md). Record the version checked and port useful changes selectively. Recheck live reload, terminal focus, grouping and the native restart scenario.

- [x] [Stage and activate committed local main](LAUNCHER.md) with independent recovery. Check storage and renderer readiness, back up compatible data and preserve newer notes through rollback. Verify with disposable releases and keep live installation separate.
- [x] [Recover exact assignments](WAKE.md) with the desktop closed. Save wait intent, retain uncertain claims and verify one notice after downtime. On Linux the [installed launcher](LAUNCHER.md#start-and-check-core) starts Core on demand and managed desktop switches replace it.

## 2. Start and find conversations

Local Claude and Codex are available for personal testing. The [native checks](ARCHITECTURE.md#local-claude-conversations) use disposable offline sessions. Verify the everyday account and desktop experience separately before marking the workflow complete.

- [ ] Start a native local Claude Code background conversation from any page. Show the resolved directory and CCAM profile before launch. Verify that Review and its parent Authentication use separate stable directories under the active profile. Preserve files through tree edits and keep earlier sessions in their original locations. On each new Start ensure Claude trusts the managed nodes root for that CCAM profile.
- [ ] Preserve multiple conversations per page across renames, moves and restarts. List them on the page. Open or focus the correct native terminal in Herdr App. Show missing attachments and uncertain launches. Verify closing Rig leaves Claude running and reopening reconnects to the same session.
- [x] [Link an existing Codex conversation](CLI.md#link-a-running-coordinator) and verify a running external coordinator in the [offline workflow](WORKFLOW.md#link-an-external-coordinator).
- [x] [Identify running Codex agents](CLI.md#identify-a-running-agent) and supply thread-specific guidance. Verify independent discovery for a coordinator and two workers on one page [offline](WORKFLOW.md).
- [x] [Name Codex workers at creation](CLI.md) and show verified activity on the open page. Exercise simultaneous workers, stalled reads, saved edits and cold restart offline.
- [x] [Create multiple Codex conversations from the CLI](CLI.md) on an existing page, see them in the running desktop and message each by Rig UUID. Verify lost replies, concurrent starts and unsaved drafts offline.
- [x] Add local Codex as a second provider. Verify [shared daemon attachment and reconnect](ARCHITECTURE.md#local-codex-conversations) with empty and populated threads in a private offline profile.
- [ ] Explore navigating back from Herdr App.
- [x] Read Codex text history, send replies and keep drafts across page switches in the current window. Verify with two same-named conversations and an uncertain receipt.
- [x] Recover an interrupted desktop reply across restart with the original client ID and text. Verify two identical sends stay distinct with missing history and no automatic replay.
- [ ] Extend quick replies to selected Markdown and background execution based on the experiments. Distinguish queued, delivered and answered. Require explicit confirmation before replacing lost context with a new conversation.

## 3. See what needs attention

- [x] Verify [Herdr App grouping](ARCHITECTURE.md#herdr-app-sidebar) with real associations in a disposable home. Check ordinary rows, priority, folds and automatic startup with a competing default profile.
- [ ] Back up existing custom settings and disable legacy custom integrations reversibly at the agreed switchover.
- [ ] Show questions, recent outcomes and a path to the evidence on the node. Try the morning workflow across several simultaneous conversations.

## 4. Link conversations as needed

- [x] [Delegate on the same page](CLI.md#delegate-on-the-same-page) and navigate between both chats using the latest saved queue receipt. Check that an ordinary follow-up leaves the delegation intact.
- [x] [Request a notification](WAKE.md#keep-a-wait-running-with-the-desktop-closed) for an exact assignment from chat, confirm the recipient and inspect the saved result.
- [x] [Delegate explicitly](CLI.md#delegate-on-the-same-page) from the CLI and open either peer from the saved queue receipt in desktop.
- [x] Inspect saved watches from a Codex row and open a related conversation on the same page. A saved watch records an assignment notification request. It does not prove who delegated the work.
- [x] Exercise a [scripted journal keeper](../experiments/journal/README.md) with two overlapping assignments, a newer reply, a quiet outcome and replay. The fixture owns publication.
- [ ] Start with a one-off investigator tied to a message. Link existing conversations, inspect the relationship and share a result deliberately.
- [x] Generate a journal entry on request from completed text. Store the entry independently of provider retention, inspect its verified source range and link it to affected pages. Show the latest saved Codex token counters separately from helper costs.

### Rig Core and automatic journaling (#43)

The desktop can close or restart without ending accepted work. Keep intent and progress in the profile. One Rust process owns background execution per profile. Start with the existing [wait executor](WAKE.md). Keep native identity checks tied to their original caller.

1. [x] #44 Promote the wait executor to `rig-core`. Keep `rig wake` as a client. Prove ownership, status, exact notifications and recovery through release replacement.
2. [x] #45 Extract a single headless journal review from the desktop in parallel. Reuse the manual entry path and check keeper isolation, quiet outcomes and uncertain generation.
3. [x] #46 Complete #40 using Core for opt-in automatic journaling. Use the [recovery rules](CONVERSATIONS.md#journal-recovery) from #48 and the five-turn or five-minute policy in #49. Verify catch-up with the desktop closed, pause during shutdown, restart after interruption and no duplicate provider requests on uncertain outcomes. The desktop-only scheduling prototype is held out of releases.
4. [x] Define and verify the [Core operation contract](GOAL.md) through #63, #64, #65, #66 and #67. The [public CLI list](CLI.md#listing-through-core) requires proof of caller access (#50, #53).
5. [x] #68 Verify the combined lifecycle and storage changes including #59. Check interruption and recovery with CLI and desktop together.
6. [x] #60 Move remaining storage callers to the verified owner. Keep caller permissions and document local access.
7. [ ] #61 Finish #47 by retiring the separate `rig-pages` executable. Verify a fresh install, concurrent clients and restart.
8. [ ] #58 Review ownership across the migration. Record cumulative evidence before returning to the conversation workspace.

### Further experiments

- [ ] Compare excerpt-based [journal generation](CONVERSATIONS.md#journal-keeper) with fresh forks for fidelity, compaction and measured cost.
- [ ] Add time-based observation, selective memory and access controls as needed. Exercise duplicate events, overlapping triggers, cancellation, limits and feedback loops. Try the silent reviewer and intent guardian before generalizing.

## 5. Coordinate across pages and machines

- [ ] Let a personal coordinator watch chosen conversations and surface dependencies, conflicts and requests for decisions.
- [ ] Try the [game rendering investigation](CONVERSATIONS.md#a-rendering-investigation-that-branches-and-rejoins). Watch a report, split the work, fork competing experiments and resume a stopped parent when all finish or a deadline arrives. Compare results in the original document.
- [ ] Add remote hosts. Keep local work usable through disconnections. Verify host changes, reconnection and identical provider IDs on different machines. Decide sharing separately.

## Review history

The #60 implementation passed full review and focused verification after a foreground wake correction. Of 12 operations traced with Core running, 11 previously took SQLite locks in the client. All 12 now use Core without taking those locks in the client. Nine read-only operations also worked offline. Editing and listing completed while the provider stalled. A new Core could start while a client waited on provider history. Sends and delegation survived restarts on both sides of queue acceptance without a duplicate. A private installed desktop recovered the exact note after an interruption during database growth.

During #60 review a foreground wake returned uncertain after a matching queue receipt or an exact history observation when it could not replace the wait file. Lost-reply tests exercised missing provider evidence while local saves still worked. The [wake regression](../desktop/pages.test.mjs) denies directory writes after the permanent claim, checks both confirmations and a dropped reply, then races fresh recovery processes and counts queue adds. Foreground reporting now preserves confirmed outcomes and flags the failed local update separately.

During #60 the sidebar returned success with an exclusive profile lock and no available Core. The existing permission tests checked the public list and pages routes, leaving direct helper reads untested. The [helper regression](../tests/wake/list.py) now requires refusal under that lock and successful read-only access online and offline. The [wake release fixture](../tests/wake/offline.mjs) also used an unrelated CLI after switching builds. It now verifies rejection of that CLI and uses the matching sibling for new reads and sends.

The #68 integration against 7819742 passed full review and focused verification after two corrections. A lost save receipt discarded a known native session ID. A failed list refresh could hide a confirmed action. [The launch tests](../desktop/pages.test.mjs) now check each outcome and one launch on replay. The caller keeps the provider result even when saving the association or refreshing the view fails.

A managed launch could reject a recoverable note after a crash. Read-only validation blocked SQLite rollback. A first correction handled a spill but still read the unfinished database when a growing save had updated its page count before extending the file. [The activation tests](../deploy/test_activation.py) interrupt the writer during growth and check the exact committed notes, invalid markers and an unsupported schema. A private installed desktop also recovered the last saved text and reused one Core on a second launch. Revisit ownership of startup validation during #58.

During #68 verification, the [Ctrl+C test](../desktop/pages.test.mjs) could miss registration of a watch when a delay before clicking outlasted an idle connection. That timing failure reproduced independently. The cause of the original missed child remains uncertain. The fixture now holds the matching receipt after registration and releases Core before draining storage. Both admitted and stalled watches passed with delays before the click and during history retrieval.

During #68 conversation integration, a CLI reservation with a multiline name or uppercase request UUID returned Fresh and left a pending row. Like earlier binding and delegation checks, field validation depended on the caller. CLI tests stopped at argument parsing and storage tests challenged framing and malformed IDs without checking validly encoded names or case. The CLI and [reservation writer](../desktop/src/conversations/state.rs) now check the same rules before replay. Imports retain their own normalization. The [Core fixture](../tests/wake/list.py) checks rejection, fresh creation and replay against SQLite. Round 6 focused cumulative review against 1a40102f passed for creation inputs and both saved-label writers.

In #68, Core accepted a CLI bind on Claude and cleanup erased an uncertain Codex reservation and label. Replay returned Fresh. Tests varied the operation without varying the saved provider. The [writer](../desktop/src/conversations/mod.rs) now matches the binding provider and limits refusal cleanup to unbound Claude rows.

Round 7 found that a hidden import and a later bind could claim case variants of the same Codex UUID. Selector and retry tests missed two owners in one root. The shared update now enforces the [CLI lookup](../desktop/src/conversations/cli.rs) identity rule. The [Core fixture](../tests/wake/list.py) and [local tests](../desktop/src/conversations/state.rs) cover both orders through restart and undo. Round 9 focused cumulative review passed for both write orders and pending launch transitions.

Round 9 found two gaps in the shared state protocol. Creation tests missed a malformed replay key returning a successful miss. Stale claim tests missed enrichment changing the start of a living process. Keyed inspection now checks UUID syntax before lookup and enforces lowercase for CLI. [Pin](../desktop/src/conversations/herdr.rs) checks claim identity and storage derives enrichment from the original plus selector and optional ticket. Local SQLite and Core tests challenge both across reopen. Six rounds required changes. Focused cumulative review is pending.

During #68 integration the installed sidebar lost its Rig names and groups. The isolated release omitted the Core executable required by its dispatcher. A direct command check missed that difference. The [native fixture](../desktop/native-smoke.py) now includes Core in both releases. Removing it from either release reproduces the refusal.

Cold Herdr startup also timed out intermittently. Delaying the host font scan reproduced the timeout. Hiding every system font let startup finish but crashed Herdr on sidebar hover. The native tests expose two read-only system fonts. Check the collapsed sidebar tooltip and terminal symbols alongside cold launch and restore. The controlled test confirms timing sensitivity. The original timeout had no trace.

During #68 integration a CLI creation replay returned a verified thread after the database changed during the final history lookup. The launch checks covered configuration and the first binding, leaving the replay path untested. The [replay test](../desktop/pages.test.mjs) replaces the profile during that lookup and requires uncertainty with the same request ID and one total launch. The shared native lookup now checks the original profile again before returning a selector.

On 96bcf80, replacing pages.sqlite during target metadata still let both CLI send and delegate queue work once. The lost delegation receipt test interrupted storage after the add, missing the earlier authorization gap. The CLI now retains the original profile and rechecks it and the bindings immediately before submission. The [dispatch tests](../desktop/pages.test.mjs) count zero adds on substitution during preflight and one with a preserved receipt after acceptance.

During #59 review a lost Core receipt left Open waiting for a terminal the bridge had never requested. The earlier spawn refusal and missing terminal response checks both missed interruption between nonce commit and dispatch. The [desktop regression](../desktop/pages.test.mjs) suspended the bridge across commit and stopped Core. It found a pending nonce with no terminal command. The surviving caller now tries to release only its own unclaimed nonce before returning the error. Focused cumulative review passed across launch, terminal attachment, queue submission and wake claims.

During #67 integration, replacing the database after opening chat but before Send redirected a real desktop request to a different simulated thread with the same Rig ID. Profile checks during a CLI request and across editor bridge restarts missed the handoff from an already open window to a fresh client. Main now checks the window’s physical profile at each fresh launch, before using reads and before recovery file operations. The [Electron regression](../desktop/pages.test.mjs) verifies zero adds, the exact editable draft and one correct send after restoration. Focused cumulative review of the desktop handoff over d7ff846b passed after fixing retry when a refused launch left a recovery copy. Isolated probes also covered confirmed receipts, activity, watches and manual journal generation.

At 96bcf80 a same-user listener replayed a Pending wait after Core exited. Submit succeeded for a different recipient while disk showed Observed. Lost-reply tests covered silence and missed plausible stale replies. The CLI now verifies Core and the saved registration. The [peer regression](../tests/wake/status.py) exercises replay, identity mismatches and progress during receipt.

During #67 a direct journal commit without an attempt advanced quiet progress after explicit resolution. Wrong-ID checks while held missed the optional path with no hold. The [process regression](../desktop/tests/journal.rs) now checks both quiet progress and publication after resolution and during a replacement claim. Both require the exact held attempt.

During #56 integration a save committed during tray quit returned an error. A CLI list also failed after receiving the complete snapshot. Both clients required the sender to stay alive after delivery. Suspending the bridge had previously counted as losing a receipt even when all bytes arrived. The [desktop](../desktop/pages.test.mjs) and [list](../tests/wake/list.py) fixtures now stop the sender before writing and separately consume buffered results after replacement. The [tray editor](../tests/wake/tray-editor.mjs) also waits for the created page and editable title before taking the writer lock after a run failed with a locked database.

During #56 integration over 5daade8, quitting Core with a held wait sweep left a fresh edit on Retry. The earlier tray test resumed a failed draft only after exit. The [private bus test](../tests/wake/tray.py) now verifies save and reopen while jobs drain. The installed launch tests missed a successful offline save holding the profile lock during startup and a storage probe outlasting its socket. Both left Core offline. The [session test](../deploy/session.test.mjs) now overlaps admission with a real autosave and expires a real probe. [Activation checks](../deploy/test_activation.py) cover persistent silence and count lost close requests.

The combined #56 review also found that a save queued behind a CLI list at final shutdown returned a connection reset. Earlier tests queued a raw socket and finished editor saves before releasing the sweep. A delayed launcher also reversed a later tray quit after the desktop became healthy. The [tray scenarios](../tests/wake/tray.py) now count the queued edit through reopen and check two pending launches followed by a fresh open. The [session scenario](../deploy/session.test.mjs) counts supervisor starts even after removing the startup gate.

During #52 review, closing a loaded window before the first launcher health response could leave Core offline. The initial session test waited for Core before closing. The [installed Electron test](../deploy/session.test.mjs) now holds the probe until after normal close and verifies the owner survives reopening. Ordinary startup can verify an initialized profile after exit. Managed activation still requires a healthy live desktop.

The combined #45, #46 and #49 review covered background ownership, journal recovery and adjacent waits. The current-version beta scope excludes mixed releases. The integrated build passed 43 journal, history and control tests and 63 desktop tests. Isolated Codex with a simulated model confirmed the real five-minute idle threshold, quiet coverage, window-free publication, restart during generation, saved pause and retained entries after source loss. A competing writer test covers the database lock that a short-lived format probe previously released during discovery.

For #44 the offline wait suite exercised lost receipts and recovery. The supervisor switched between privately staged 73a6a6d and 7e71334, first upgrading, then rolling back and upgrading again. The previous process exited before the next became ready. A second service was refused on each release. The new status command identified the actual process and stopped succeeding after shutdown.

During #40 integration, a dispatched Pause followed immediately by close lost the setting. The original pause test waited for the receipt before closing. Delaying the desktop write 1.65 seconds reproduced enabled automation on reopen. Settings now drain with accepted journal and link writes, and the [regression](../desktop/journal-auto.test.mjs) checks restart with confirmed and lost replies. Focused cumulative recheck passed. The isolated desktop reopened paused after the delayed write.

Journal link review caught a failed save appearing on a different entry after dismissal. The renderer test covered a lost receipt while the picker stayed open and missed dismissal during the write and reread. The picker now keeps the initiating entry visible through both phases. The regression holds each reply separately and checks Done, Escape and the next entry.

During #40 review a manual journal review held the only enabled conversation while discovery read its candidates. An empty result stopped checks even after the manual commit. Tests had raced generation but missed discovery during admission. Main now wakes discovery after manual completion, including uncertain receipts. The [gated scenario](../desktop/journal-auto.test.mjs) releases discovery before the manual result and verifies the next turn runs automatically.

The owned Herdr App sidebar and release workflow passed cumulative review. The private app reloaded three successive valid versions in one window and kept the last valid sidebar after a broken edit. Two disposable releases switched the sidebar with the desktop on upgrade and rollback. A failed candidate recovered the confirmed release without publishing the broken candidate.

Closed profile relocation passed cumulative review after the installed launcher refused a substituted marked copy and the sidebar grouped surviving and fresh attachments by physical database. Tests using only checkout discovery and newly opened terminals had missed both cases. The integrated checkout passed 60 desktop scenarios. In a disposable profile the original executor registration survived two moves with its deadline intact and delivered once. A parallel copy could not claim it. The native test now checks both retained providers after a release switch.

Cumulative review of local delivery through 262574a passed after fixing terminal interruption of chat sends and watch submissions. The integration checkout passed 60 desktop cases and five control cases. With offline Codex, a coordinator delegated to two workers, followed up, kept the original links and received one matching notification. In an isolated upgrade and rollback trial between 92cae70 and 45cd7af the database, note, running executor and deadline survived both switches. The [launcher guide](LAUNCHER.md#running-from-the-checkout) covers repeated interrupts under mise. Live installation, profile relocation and daily use remain separate decisions.

Record [missed failures](REVIEW.md#detect-what-reviews-miss), their evidence, fixes and recurrences here. At milestone close record the reviewed baseline, scope, verdict and outstanding checks. No desktop production milestone has closed yet.

The earlier chat prototype exposed ordering, stale state, lost draft, cleanup and workspace ownership failures. Keep these risks in mind when reusing its code. The [historical evidence](archive/PLAN.md#review-history) belongs to that prototype.

During first-increment verification, Enter moved focus from the title and inserted an unwanted leading newline in CodeMirror. Build and type checks could not exercise browser default actions. The title now cancels Enter before moving focus. The [desktop test](../desktop/pages.test.mjs) checks exact stored Markdown and the visible line after switching and restarting.

Right-clicking the middle page of three focused Page actions. Alt+Down did nothing until Escape because shortcut tests targeted page buttons directly. The menu and row now share key handling. The Electron regression sends keys to actual focus and checks order, active page and focus. Focused cumulative review passed across tree commands, sidebar undo, history capture and Quick open.

During tree management verification, a keyboard reorder immediately after indent could use the old siblings even after the database changed. Storage tests missed the gap between acknowledgment and React rendering. Workspace now commits the updated rows and focus synchronously at the transition boundary. The desktop scenario issues consecutive keyboard moves and checks both the saved parent and visible order.

During a locked deletion, Shift+F10 opened a menu whose target disappeared on commit. Choosing Add child then blocked navigation and undo until restart. Idle menu checks missed the separate keyboard and pointer guards. Both now consult Workspace and resolve the target by live ID. The locked-delete test exercises both paths and checks focus and undo. Focused cumulative review passed for both command timing incidents. A forced immediate reorder caught delayed rendering in a disposable build. The standard test waits for the new rows and checks settled order.

Moving a focused root past a tall expanded branch left it offscreen because focusing an already focused button did not scroll it. Short trees and focus assertions missed this. The renderer now reveals the committed focus target. The Electron test moves a root past 34 children in both directions and checks the full row against the sidebar bounds without refocusing it.


During navigation verification, deleting the active last page selected the previous page and Back appeared to do nothing. Ordinary navigation checks missed the same page at the top of history after fallback. Deletion now removes redundant visits. The desktop test checks Back and Forward after deletion.

With text in the Markdown editor, Alt+Left could move the caret before a second press went Back. Separate tests of the navigation buttons and tree shortcuts missed the conflict with CodeMirror. Navigation now reserves plain history shortcuts before editor handling and leaves tree moves and modified selections intact. The desktop test checks both directions in populated notes. Focused cumulative review passed. Reverting to bubbling in a temporary build reproduced the failure.

After scrolling Quick open, filtering could retain the first result offscreen. Like the earlier tree move, the same DOM node remained mounted. The results now reset on query change. A narrow Electron test checks both the keyboard target and IDs beside long paths. Focused cumulative visibility review passed for filtering, the tab strip and tree reordering.

Two ad hoc review runs used the shared display after virtual display startup failed. Temporary profiles isolated storage but could not protect keyboard focus. Use the [desktop test harness](../desktop/pages.test.mjs) for reviews with headless Electron and no inherited display. Stop if headless launch fails.

Closing the last tab and reopening the same page could leave Back pointing to the current page. Restart tests reset history and missed this recurrence of the deletion fallback problem. Navigation now skips the current ID on every selection and after pruning deleted IDs. The regression covers same-session reopen, a different destination and removal of a Forward target. Focused cumulative history review passed with both previous failures reproduced by removing the safeguards.

An immediate second switch could capture a restored editor at scroll offset zero before CodeMirror measured it. Ordinary Playwright clicks left enough time for layout. Restored views now measure before another switch can suspend them. The Markdown test exercises two page changes within one frame and checks the previous scroll position.

During local Claude review, an explicit account check could fail before dispatch and leave a permanent uncertain launch. A changed-default test missed failure of only the named account. The [desktop scenario](../desktop/pages.test.mjs) now checks that refusal saves no link and a corrected launch succeeds. Review of the fix exposed a second boundary within Tokio spawn. Output registration can fail after the child starts. An injected failure in a disposable build left one fixture session and zero links. [Command handling](../desktop/src/conversations/command.rs) now separates OS spawn from receipt handling. The same interruption test recovered one link after restart and replay left one session.

Local Claude implementation review round 5 reproduced the same dispatch distinction at Herdr creation. Removing the fixture executable after listing but before creation left an unsent attempt permanently pending after restoration. The existing failure test started a client that then exited, so it exercised uncertain delivery only. Rig now releases the matching unpinned attempt on definite non-dispatch. The restored fixture created one space for one existing job after explicit Open. Possibly dispatched attempts remain pending. Focused cumulative review across launch, terminal creation and delayed attachment passed, as did implementation round 6.

Automatic trust review caught a read-only config replacement. The original test removed all write bits, missing an owner without write permission when group write remained. A disposable 0464 config reproduced a launch. Rig now checks effective write access and ownership before replacement. The regression verifies unchanged bytes and mode, release of the lock and attempt, and zero background invocations.

The native attachment test could time out when Herdr clipped the last character of Claude’s banner. A failed run showed the correct full inventory name, UUID and foreground selector. The test now checks those identities directly and uses a visible name prefix alongside distinct draft markers.

The first custom sidebar preview kept Git ordering but lost branch details on linked Spaces. An empty folder hid the omission. The offline preview now initializes a disposable branch after launch and retains the stock tree and Git tail. A separate folded hover over an unverified attachment exposed an internal tab ID. The preview exercises that tooltip with an explicit internal name and filters candidate labels before either view renders.

A desktop check sampled Markdown scroll at 2345 px and restored at 2350 px. Text was visible before the caret finished scrolling. Six instrumented runs showed the same five-pixel adjustment by the next frame. The test now samples after that frame and still requires exact restoration. The immediate second switch remains synchronous.

An extra Codex screenshot run timed out waiting for an independent native client to show the simulated reply after daemon replacement. Earlier runs passed and two diagnostic repetitions recovered the exact history. The cause remains unconfirmed. The offline check now distinguishes client startup from history replay and retains the fixture screen on a replay timeout. The recovery screenshot allows a full sidebar refresh before capture.

The first Codex smoke test started a managed daemon from the current CLI. That missed a reboot with CLI 0.177.3 and managed daemon 0.157.1, where naming could report a rollout path before the file existed. Three Opens reproduced three shell spaces. The [native drift scenario](../desktop/native-smoke.py) checks both daemon version fields, real native resume and repeated attempts while the file is absent. The [desktop test](../desktop/pages.test.mjs) withholds the history response after binding and verifies recovery of the saved ID across restart.

CLI creation review reproduced a native thread UUID becoming another conversation’s Rig key. The original check rejected that UUID only before the second creation. Sending with it afterward queued work on the wrong thread. Rust now checks both reservation and binding, including deleted pages. The [offline check](../desktop/cli/offline.mjs) tries the conflicting creation and verifies no start or queue add. A store test covers binding in the opposite order.

During named worker verification the offline test saw the saved name but missed a first insertion between schema inspection and listing. A two-connection test observed the new row without its name because SQLite could answer the metadata call from cache before taking a snapshot. Both lists now read sqlite_schema through SQL in the listing transaction. The store regression commits the first named worker between those reads and checks both snapshots.

During agent discovery verification a concurrent rebuild changed the running desktop core’s executable name. Inferring its role from that name refused a valid start. A standalone rerun missed the overlap. Replacing the core between Preview and Start reproduced the refusal and then succeeded with explicit desktop and CLI origins. The [workflow](../tests/workflow/offline.mjs) also runs a renamed core without its sibling CLI and verifies that it cannot advertise itself or reserve a conversation.

The first picker screenshot showed the reader’s client name on conversations started by a different fixture client. Checking for a populated originator missed that distinction. The picker now limits source labels to recognized source kinds and the metadata test leaves an originator alone unknown.

After c03cec7 the picker failed with a generic error after reboot. The workflow started the daemon before browsing, so it missed a dangling control socket without a listener. A disposable Electron reproduction showed the same failure. The shared adapter now distinguishes connection absence from protocol errors and permits startup only for import, creation and resume. The offline workflow exercises a stopped installation, repeated browse and a standalone TUI.

During recovery verification the server inherited open Electron profile files and pipes. Successful picker operations missed the leak. Playwright hung on desktop exit and the private server’s file descriptors showed the profile still open. Filtered commands now mark descriptors above standard error close-on-exec. The workflow waits for desktop shutdown and verifies the server is still reachable.

On 90adc17 the recovered server answered version queries but native stop refused it as unmanaged. The earlier test verified availability alone. With normal Codex updates approved, Rig now requests native startup. The offline workflow stops the recovered daemon through Codex after repeated Browse and again after desktop exit.

A repeated desktop Start sent directly to the core could wake a stopped daemon for a saved request. Electron consumes previews once and the CLI already checked replay, so neither exposed it. Both callers now check for a saved receipt in the shared launch path before contacting Codex. The native smoke test replays the same preview after daemon loss.

A running Codex coordinator appeared in the picker but failed to link in the 0.179.0 offline reproduction. The original fixture started only fresh threads, missing a check that rejected all fork ancestry. The [link scenario](../tests/workflow/link.mjs) now forks a same-named coordinator, checks discovery and verifies that a send and wake reach only the fork. Managed creation still rejects forks.

A reverted fork appeared in the picker but failed to link on cca92f4. The previous fork test missed a second native history state. In the 0.179.0 offline reproduction, Codex listed both files and read the current rollout with a second UUID. Rig required the thread ID at the end. The [workflow](../tests/workflow/link.mjs) now reverts a real fork and checks ownership and retained history. Focused cumulative review of picker identity, history and delivery passed.

A kept Codex terminal returned as a shell after Core stopped. The earlier restart fixture closed only the App window. The [cold test](../desktop/restore.py) now replaces all processes. A prototype notice printed before exec disappeared on a repeat run despite successful transcript replay. Verified Open and Check report restoration directly in Rig.

On 7a73dd1, Ctrl+C in the launch terminal could kill storage during the final layout write and leave Rig open. Window close tests missed the shared foreground process group. Pausing storage across a real terminal interrupt reproduced the failed write twice. Electron now starts storage in its own session. The [desktop tests](../desktop/pages.test.mjs) interrupt the mise task with storage paused, verify the edit and layout after exit and exercise a genuine save veto and retry.

Sandboxed workers stopped when `whoami` reported the same error for a denied socket and an offline daemon. The offline workflow checked refusal without distinguishing the cause. A disposable listening socket with mode 000 reproduced the ambiguity. The [CLI test](../desktop/src/conversations/cli.rs) checks both permission codes against missing and refused sockets and a wrapped denial. Only the direct denial matches the one-time approval guidance.

Profile review found that Electron opened `p` for `link/../p` while Linux resolved the symlink into another parent. A disposable desktop launch confirmed the mismatch. Alias tests missed traversal after a link. The [selector test](../scripts/profile.test.mjs) now requires rejection before normalization for all three directory inputs. The same incident extended to a parent component inside a symlink target. Standalone Node agreed with Linux while Electron chose the other directory. The desktop regression now verifies refusal with both defaults and overrides, unchanged databases and explicit recovery of both titles.

A second rig-pages process could create a child without the desktop showing it. Startup and local tree checks missed external writes. During refresh design review a sibling move after an external save also showed the new title over old Markdown. The desktop regression checks live insertion and keeps both active fields together across tree snapshots until the editor closes.

During external refresh review, reopening an unchanged CRLF note reset scroll from 2374 px to zero. LF fixtures missed the raw string comparison against CodeMirror’s normalized text. The editor now compares logical documents and the external child test checks scroll and selection after reopening a CRLF note.

During external refresh review a rename removed Quick open’s highlighted match and Enter tried to open an undefined page. Query-driven filtering checks missed results changing while the query stayed fixed. Finder now tracks the highlighted ID and tests cover shifting, disappearing and empty results.

Launcher review found that truncating the selection for AB to A could silently launch retained A. Restore tests always wrote complete records. The [launcher tests](../deploy/test_launcher.py) now truncate the record directly, verify status and launch refuse it and recover through restore. Both readers require the final line feed through the same parser.

In the offline relocation trial, design and the first workflow run assumed distinct stored native IDs implied distinct conversations. Giving an external row the uppercase spelling of the managed UUID reproduced a pending resume despite ambiguous identity. SQLite's case-sensitive uniqueness allowed both. The trial was retired. Keep case-insensitive identity checks for provider operations.

At 1e6f929 a second Rig release reported a live Codex attachment as unverified while the launching release still focused it. The restart check ran every reader from the same executable path. The [offline fixture](../desktop/restore.py) now checks both directions between retained releases, including refusal after a native switch and from a copied profile.

During release focus review a copied database could focus an imported terminal after recovery. The launch-only copy test missed that Core shows just the shell command after recovery and the external folder is still valid. The pin now binds the helper’s database, key and nonce. The restart test challenges copied profiles after both startup orders and during recovery. A separate probe redirected a pre-binding ticket inside the original shell and the new helper claimed the copy. The helper now requires prior binding evidence before takeover.

On ec3448a two dropped history reads ended both foreground watchers while their assignments were active. The original wake fixture dropped only a send receipt. The [offline scenario](../tests/wake/offline.mjs) now drops simultaneous reads, checks retry and exercises explicit recovery after all Rig processes exit.

On 5bebab1 a loaded window reported healthy with its storage process stopped and again after the process exited. The initial control checks covered failed startup and a paused renderer but missed storage loss after load. Each probe now requires a fresh read on the editor child. The [control regression](../desktop/control.test.mjs) suspends and terminates that disposable child separately, verifies save recovery and checks socket removal after clean exit.

Sidebar discovery with a rollback database and a stray WAL created a shared memory file even on a read-only connection. A WAL-mode test missed the inconsistent pair. Discovery now rejects either a WAL header or a neighboring WAL before SQLite reads. The regression checks directory entries and file contents.

During #29 review, forcing the wait listener to fail while a sweep was blocked let a second owner acquire the profile before the first finished writing. SIGKILL tests ended both threads together. The lock now outlives runtime shutdown. The [offline test](../tests/wake/offline.mjs) exhausts descriptors during a held provider read and checks lock contention before releasing it.

During sidebar grouping review, folding a Rig agent changed an ordinary split peer's label to the shared tab name. Separate tabs in the restart check hid the problem. A disposable native split reproduced it. Herdr now gets all native peers for label selection and the projected order for navigation. The restart test compares the peer's label across a fold and checks its focus target.

On 270352f the storage Ctrl+C failure recurred in desktop chat. The terminal test paused storage without an admitted send. With an offline queue receipt held, a real terminal interrupt ended the sender and showed Receipt unknown. Electron now isolates each sender and waits through child close. The [terminal test](../desktop/pages.test.mjs) checks one matching addition, Queued during the save, and bounded shutdown with a stalled sender after storage exits. Focused cumulative review of storage, chat and activity shutdown passed.

On dbd29ee a second terminal Ctrl+C after a veto and retry lost a fresh edit and layout. The veto test closed the window normally after retry. Electron 45.8.2 no longer caught SIGINT after the first interrupt. Main now routes each interrupt to window close. The [direct terminal regression](../desktop/pages.test.mjs) checks both close handshakes and committed data. Separately, mise 2026.12.13 exited 130 on the second interrupt. A disposable task recorded SIGTERM from mise followed by SIGHUP from the terminal. With Electron under mise, Chromium reported a fatal GPU process failure during the delayed save.

During #29 verification the picker test passed alone but full-suite teardown hit ENOTEMPTY and left the simulated listener open. The fixture removed its home after requesting Electron exit while profile files could still change. Both desktop fixtures now wait for process exit before removing disposable profiles.

On fca1fb5, #29 cumulative review caught the storage and chat Ctrl+C failure again in desktop watch submission. Closing during history verification missed the admitted child. With the executor paused, a terminal interrupt killed the CLI and showed Registration unknown even though the executor later saved the wait. Chat and watch now share process isolation for mutations. The [terminal scenarios](../desktop/pages.test.mjs) distinguish preflight, a confirmed receipt during shutdown and a stalled submitter. The notification test counts requests after lost replies because one saved wait can hide repeated submissions.

During physical profile review a backup of an imported conversation at the original pathname focused a live terminal when the pin lacked a launch binding. Prior copy checks used a different pathname. The same helper command can match a substituted database. Focus, sidebar and recovery now require database evidence. A disposable native reproduction and the [binding test](../desktop/src/conversations/herdr.rs) cover the gap. Focused cumulative review of focus, sidebar and recovery passed.

Cumulative review of the physical profile change found that two directories could still share the same database through a hard link. A copy at the same name and a hard link under another name exercise different ownership checks. Rust now requires a single-link regular database. The [native sidebar test](../desktop/sidebar/restart.py) checks both cases and recovery with the original file.

During #55 verification the first tray run passed but a repeat missed a late KDE watcher. Registration could report success with no watcher before the library subscribed to changes. Core now requires confirmation and retries failed registration. The [private bus test](../tests/wake/tray.py) waits for a failed attempt before starting the watcher and then replaces it again.
