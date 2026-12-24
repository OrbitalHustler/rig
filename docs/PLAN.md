# Rig roadmap

The [vision](VISION.md) and [linked conversation design](CONVERSATIONS.md) describe the product. This roadmap records verified capabilities and what to try next.

## First beta

Use the [local desktop](ARCHITECTURE.md#desktop-beta-decision) for the first beta. Electron runs the editor. Core owns the database. During an outage the editor keeps [local drafts](PAGES.md#markdown-editing-history) and reconnects automatically.

Try one real morning of work with the local outliner. Use the Workspace mockup as the reference, including its compact tree, tabs and collapsible right panel. Start with a single Markdown editor. Add the panel when it has useful context to show, such as a heading outline. The release test is simple. Capture a thought, organize it, switch away, then find it tomorrow with the latest text intact.

The initial page workflow includes tabs, title search, moves, undoable deletion and workspace restoration. Use [observed friction](FRICTION.md) to choose the next improvement.

## Explore the experience

- [ ] Iterate on the tree, tabs and Markdown page. Compare inline creation and renaming, live Markdown rendering and the placement of conversation controls. Try a long note and a collapsed branch containing an agent that needs attention.
- [ ] Try [delegating a sentence](PAGES.md#from-a-sentence-to-a-side-conversation). Compare an icon, a live link and a card for the same side conversation. Let the title evolve while the reader edits. Verify that a custom label stays put.
- [ ] Preview the real Herdr App desktop sidebar in isolation. Mix ordinary and Rig Spaces. Demonstrate a group rising on a question from a deep descendant, staying together when collapsed and disappearing after its last relevant agent leaves.
- [ ] Mock a quick reply, a background conversation with no terminal and a one-click jump to an attached terminal. Right-click a message to investigate it. Try adding a journal keeper to an existing conversation and inspecting its last run.
- [ ] Try a [coordinator with two helpers](CONVERSATIONS.md#see-what-a-conversation-is-producing). Open a preview from the page while its author keeps working. Change the activity text and check that the result stays easy to find after the helper stops.

## Remaining integration experiments

The beta uses the [shared Codex daemon](ARCHITECTURE.md#local-codex-conversations) and [native Claude Code background sessions](ARCHITECTURE.md#local-claude-conversations). Use isolated experiments to compare alternatives. Record the version, setup, evidence and limits in the architecture map. Keep live provider use opt-in.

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
- [x] Verify two pages retain their own edits across switching and restart. Force a failed save, keep the draft visible and retry successfully. Confirm normal close drains edits and frees the window connection. Installed Core keeps running for background work. Inspect the running UI and provide a screenshot and launch instructions.

### Finish the tree and persistence checks

- [x] Launch a dedicated desktop window with its own identity. From an empty state, create two roots and a child, rename them, expand and collapse branches, select any node and edit Markdown. Make keyboard focus, selection and hover distinct. Include a quick way to add a sibling or child.
- [x] Autosave locally as you type. Make pending, saved and failed writes distinguishable. Preserve unsaved edits on failure and offer retry. Switch rapidly between two same-named nodes, close immediately after typing, then reopen and verify each retained exactly its own text, name and position.
- [x] Provide an isolated development profile and repeatable checks using temporary storage. Verify simultaneous independent profiles, restart and a forced save failure. Inspect screenshots of empty, populated and narrow layouts. Exercise the actual desktop launch and persistence path separately from headless Chromium UI tests.

### Beta follow-ups

- [ ] Codex 0.179.0 can still report active during a terminal interrupt. Allow about 16 ms for the race. With an active goal, Escape in a terminal near the live reader’s join or a permission lookup can start one more visible turn. Stop it again. In a private trial, interruptions deliberately placed within 25 ms of opening started 27 extra turns in 200 trials, versus zero without joining. With one live join per open turn lasting minutes and uniformly timed independent stops, we estimate roughly one in ten thousand stops or rarer. This is an estimate, not a measured incidence. Revisit when Codex offers a passive subscription. Repeat the interruption trial and require zero extra turns while showing live text.

- [ ] The journal reads all stored entries in one reply. Revisit near the 8 MiB storage response cap. Verify older entries and source jumps remain reachable with paginated reads.

- [ ] Usage reads only the last 8 MiB of the verified rollout. Revisit if large tool results hide measurements. Verify bounded retrieval behind a large result while still rejecting an incomplete tail.
- [ ] A page reads all linked entries and outgoing link IDs in one bounded reply. Revisit if large collections approach 8 MiB. Page the incoming entries separately and verify the oldest entry remains reachable and removable without losing outbound selections.

- [ ] Desktop notification confirmation rechecks full history and the profile conversation list with a three second, 8 MiB limit per read. Revisit if large histories or profiles prevent registration. Verify the exact assignment and both bindings still match under load before submitting.
- [ ] [Delegation](CLI.md#delegate-to-another-conversation) shows only the last saved confirmed client ID per pair and direction. Revisit if overlapping assignments need separate navigation. Verify both receipts remain independently accessible without replay.

- [ ] Saved watch inspection reads the entire profile through wake list. A list exceeding three seconds or 8 MiB makes the snapshot unavailable. Revisit when retained history interferes with inspection. Verify bounded access to a late match and distinguish incomplete results from absence.

- [ ] [Core](WAKE.md#installed-core-on-linux) starts on installed desktop launch. Before unattended use, verify logout and crash recovery with a disposable user manager and confirm one notice after restart.

- [ ] The [wait executor](WAKE.md) scans retained waits and checks pending work serially. Revisit if slow reads or profile growth delay short waits. Verify a healthy assignment still gets its notice before deadline during a stalled read on another worker.

- [ ] Desktop send recovery can show uncertainty after a crash before dispatch or a failed cleanup after acceptance. Revisit if Codex offers authoritative submission lookup. Verify both cases resolve without another queue add.

- [ ] The Rig sidebar groups consecutive Spaces on a page to preserve manual moves and leaves checkout families intact. If users need one header across intervening spaces, verify drag destinations and keyboard selection against native order before combining runs.

- [ ] A [wake](WAKE.md) can remain uncertain after a crash between exclusive claim and queue submission. Revisit when Codex offers authoritative idempotent submission. Verify recovery after both pre-add death and lost acceptance produces exactly one notice.

- [ ] The Codex picker scans up to 100 pages of 100 entries within the foreground daemon budget. Revisit when a large home stalls or fails to load. Verify incremental search can find a late match while earlier pages stay usable and incomplete results are clearly marked.

- [ ] Codex instructions still capture the CLI path at thread creation. If a move or cold resume breaks discovery, verify the first command after native resume finds the current executable without editing user files.


- [ ] [CLI history](CLI.md) reads a complete Codex thread within the adapter’s 4 MiB message limit. Revisit when a working conversation exceeds it. Verify paged reads recover the requested client ID and answer across page boundaries without waking a cold thread.

- [ ] Codex requires the default shared daemon and uses a thread ID terminal title to detect native switches. Revisit if this obscures tabs or an upgrade changes the title. Verify both focus and sidebar reject a switched thread while a normal client stays identifiable.
- [ ] A lost Codex creation reply can leave an unbound row. Revisit when the daemon offers a reliable creation token. Drop the reply and recover exactly one original thread without trusting its mutable name.

- [ ] The optional sidebar can omit restored Codex clients because Core shows only shell arguments. Revisit if needed for navigation. Verify decoration with independent live evidence while rejecting switched and unrelated clients.
- [ ] Stock Herdr App names are snapshots on space creation. Existing spaces can retain an earlier title after rename or detach. If this makes conversations hard to find, test an explicit refresh that preserves personal labels and never selects a terminal by name.

Record shortcuts taken in working slices here. Use one checkbox per concrete limitation with its revisit trigger and completion check. Remove resolved items after verification. The [friction log](FRICTION.md) captures observations from use.

- [ ] Local conversation actions temporarily pause editing and navigation through the shared Workspace drain. Revisit if waits disrupt writing. Verify an unrelated page can save and switch during stalled discovery without replaying a launch.
- [ ] A lost Herdr creation reply with no helper evidence leaves Check as the only automatic recovery. Revisit if a user gets stuck. Require proof of non-execution or safe supersession before permitting another terminal and exercise a delayed first request.
- [ ] Markdown history stays in memory for every visited page until exit, including closed tabs and deleted pages. Revisit if long sessions use too much memory. Measure retained state across many large notes and verify that reopening still restores each page's selection, scroll and undo history.
- [ ] The desktop loads every page body at startup. The CLI already returns a compact outline. Revisit when opening a large collection slows down. Verify that opening and switching pages fetch only the selected body while retaining pending edits.
- [ ] Under `mise run desktop`, use window close after a save veto and retry. A second Ctrl+C can terminate the task. [Direct launch](LAUNCHER.md#running-from-the-checkout) supports repeated interrupts. Revisit if mise changes signal handling. Verify both the fresh edit and layout survive a second terminal interrupt under the task runner.
- [ ] Deep branches stop indenting at 32% of the sidebar to keep titles and controls visible. Revisit when adjacent levels become hard to tell apart. Verify that six nested levels remain distinguishable and editable in a narrow window.
- [ ] Undo retains deleted pages in SQLite indefinitely. Revisit when storage growth or permanent removal matters. Verify that clearing deleted history only removes intended subtrees and keeps the surviving order intact.

### Complete the daily workflow

- [x] Reorder and reparent with drag and drop and keyboard commands. Prevent cycles. Support contextual actions, subtree deletion with undo and predictable focus after deletion.
- [x] Add tabs, middle-click to open, back and forward, and Quick open by title or page ID. Restore tabs, selection and expanded branches after restart. A rename or move keeps the same page open. Verify deletion and undo with descendants open in tabs.
- [x] **#73 Live pages and [page commands](CLI.md#page-commands)** shipped in `a4c8e0e`. Core publishes committed changes and the desktop resyncs by sequence on reconnect. Verified external edits during a failed save, revision conflicts, moves, deletion and restore while typing. The CLI lists compact rows and reads note text by ID. The follow-up in `0b0a8c9` added depth-first listing, root and depth filters and consistent [command outcomes](CLI.md#output-contract).
- [ ] Try a real morning of work. Record [friction](FRICTION.md) and verify that capturing a thought takes only a few keystrokes.

Keep live Herdr App settings untouched. Keep the old chat off the desktop startup path. Retire it separately when the desktop replacement is usable.

## Local delivery and background waits

- [ ] After Herdr App updates, periodically review upstream `sheet-side` changes against [Rig’s sidebar](../desktop/sidebar/README.md). Record the version checked and port useful changes selectively. Recheck live reload, terminal focus, grouping and the native restart scenario.

- [x] [Install committed local main](LAUNCHER.md) after a disposable Core and editor prove the final backup. [Kill the installer at each step](../deploy/test_activation.py), [drain a real draft](../deploy/session.test.mjs), keep compatible edits on rollback and require explicit consent before restoring an older backup.
- [x] **#77 Desktop and Core lifecycle** shipped in `a4c8e0e`. A session-only user service restarts Core with bounded retries. Verified reconnect, tray Quit, close vetoes, restored tabs and reading position, and [incident history](LAUNCHER.md#start-and-check-core) across restarts.
- [x] [Recover exact assignments](WAKE.md) with the desktop closed. Save wait intent, retain uncertain claims and verify one notice after downtime. On Linux the [installed launcher](LAUNCHER.md#start-and-check-core) starts Core on demand and managed desktop switches replace it.

## 2. Start and find conversations

Local Claude and Codex are available for personal testing. The [native checks](ARCHITECTURE.md#local-claude-conversations) use disposable offline sessions. Verify the everyday account and desktop experience separately before marking the workflow complete.

- [ ] Start a native local Claude Code background conversation from any page or All conversations. Verify the displayed CCAM account and trust root for the new conversation folders during everyday use.
- [ ] Preserve multiple conversations per page across renames, moves and restarts. List them on the page. Open or focus the correct native terminal in Herdr App. Show missing attachments and uncertain launches. Verify closing Rig leaves Claude running and reopening reconnects to the same session.
- [x] Separate conversation identity from [where it appears](CLI.md#deleted-pages). Keep hidden memberships through migration, a send, journal publication and Undo.
- [x] [Link an existing Codex conversation](CLI.md#link-a-running-coordinator) and verify a running external coordinator in the [offline workflow](WORKFLOW.md#link-an-external-coordinator).
- [x] [Identify running Codex agents](CLI.md#identify-a-running-agent) and supply thread-specific guidance. Verified a coordinator and two workers [offline](WORKFLOW.md). When a sandbox hides Core, `ff7c343` explains how to request one approved retry of the same identity check.
- [x] [Name Codex workers at creation](CLI.md) and show verified activity on the open page. Exercise simultaneous workers, stalled reads, saved edits and cold restart offline.
- [x] [Create Codex conversations](CLI.md#create-a-conversation) with zero, one or multiple page links. Start or import without a page. Replays keep the saved folder. Verify lost replies, concurrent starts and unsaved drafts offline.
- [x] Add local Codex as a second provider. Verify [shared daemon attachment and reconnect](ARCHITECTURE.md#local-codex-conversations) with empty and populated threads in a private offline profile.
- [ ] Explore navigating back from Herdr App.
- [x] Read Codex text history and send replies. Keep unsent text per conversation across page switches and restarts. Verified separate drafts for two same-named conversations and a successful retry after a hidden draft failed to save.
- [x] Recover an interrupted desktop reply across restart with the original client ID and text. Verify two identical sends stay distinct with missing history and no automatic replay.
- [ ] Extend quick replies to selected Markdown and background execution based on the experiments. Distinguish queued, delivered and answered. Require explicit confirmation before replacing lost context with a new conversation.

## 3. See what needs attention

- [x] Open [Conversations](../desktop/dashboard/README.md) with quiet historical results and one subscription shared with the page and conversation lists. Confirmed independent timeouts, saving during a stall, Done and Undo after Core restart, and real Codex starts, completion and interruption.
- [x] Verify [Herdr App grouping](ARCHITECTURE.md#herdr-app-sidebar) with real associations in a disposable home. Check ordinary rows, priority, folds and automatic startup with a competing default profile.
- [ ] Back up existing custom settings and disable legacy custom integrations reversibly at the agreed switchover.
- [ ] Show questions, recent outcomes and a path to the evidence on the node. Try the morning workflow across several simultaneous conversations.

## 4. Link conversations as needed

- [x] [Delegate across pages](CLI.md#delegate-to-another-conversation) and navigate between both chats using the latest saved queue receipt. Check that an ordinary follow-up leaves the delegation intact.
- [x] [Request a notification](WAKE.md#keep-a-wait-running-with-the-desktop-closed) for an exact assignment from chat, confirm the recipient and inspect the saved result.
- [x] [Delegate explicitly](CLI.md#delegate-to-another-conversation) from the CLI and open either peer from the saved queue receipt in desktop.
- [x] Inspect saved watches from a Codex row and open a related conversation in the profile. A saved watch records an assignment notification request. It does not prove who delegated the work.
- [x] Exercise a [scripted journal keeper](../experiments/journal/README.md) with two overlapping assignments, a newer reply, a quiet outcome and replay. The fixture owns publication.
- [ ] Start with a one-off investigator tied to a message. Link existing conversations, inspect the relationship and share a result deliberately.
- [x] Generate a journal entry on request from completed text. Store the entry independently of provider retention, inspect its verified source range and link it to affected pages. Show the latest saved Codex token counters separately from helper costs.

### Rig Core and automatic journaling (#43)

The desktop can close or restart without ending accepted work. Keep intent and progress in the profile. One Rust process owns background execution per profile. Start with the existing [wait executor](WAKE.md). Keep native identity checks tied to their original caller.

1. [x] #44 Promote the wait executor to `rig-core`. Keep `rig wake` as a client. Prove ownership, status, exact notifications and recovery through release replacement.
2. [x] #45 Extract a single headless journal review from the desktop in parallel. Reuse the manual entry path and check keeper isolation, quiet outcomes and uncertain generation.
3. [x] #46 Complete #40 using Core for opt-in automatic journaling. Use the [recovery rules](CONVERSATIONS.md#journal-recovery) from #48 and the five-turn or five-minute policy in #49. Verify catch-up with the desktop closed, pause during shutdown, restart after interruption and no duplicate provider requests on uncertain outcomes. The desktop-only scheduling prototype is held out of releases.
4. [x] Define and verify the [Core operation contract](ARCHITECTURE.md#storage-exchange-lifetime) through #63, #64, #65, #66 and #67. The [public CLI list](CLI.md#listing-through-core) requires proof of caller access (#50, #53).
5. [x] #68 Verify the combined lifecycle and storage changes including #59. Check interruption and recovery with CLI and desktop together.
6. [x] #60 Move remaining storage callers to the verified owner. Keep caller permissions and document local access.
7. [x] #61 Retire the separate page executable. A fresh two-binary install passed concurrent desktop and CLI use, sidebar lookup, owner restart and [interrupted activation recovery](../deploy/test_activation.py).
8. [x] #58 Consolidate validation and storage ownership. [Caller checks](../tests/wake/list.py), interrupted saves, [journal drain](../desktop/journal-core.mjs) and [wake recovery](../tests/wake/offline.mjs) passed after full review and focused verification.

### Further experiments

- [ ] Compare excerpt-based [journal generation](CONVERSATIONS.md#journal-keeper) with fresh forks for fidelity, compaction and measured cost.
- [ ] Add time-based observation, selective memory and access controls as needed. Exercise duplicate events, overlapping triggers, cancellation, limits and feedback loops. Try the silent reviewer and intent guardian before generalizing.

## 5. Coordinate across pages and machines

- [ ] Let a personal coordinator watch chosen conversations and surface dependencies, conflicts and requests for decisions.
- [ ] Try the [game rendering investigation](CONVERSATIONS.md#a-rendering-investigation-that-branches-and-rejoins). Watch a report, split the work, fork competing experiments and resume a stopped parent when all finish or a deadline arrives. Compare results in the original document.
- [ ] Add remote hosts. Keep local work usable through disconnections. Verify host changes, reconnection and identical provider IDs on different machines. Decide sharing separately.

## Review history

Keep the [lessons from missed failures](REVIEW.md#detect-what-reviews-miss) here. Git retains individual reviews.

- **Storage and restart.** A buffered receipt still counts after the sender exits. An interrupted exchange can leave a committed write without a reply. [Cut the reply](../desktop/pages.test.mjs) before the first byte and after buffering it. Check the saved data and the number of writes after retry.
- **Caller access.** The public list, private lookups and writes have distinct permissions. [Exercise each caller](../tests/wake/list.py) with Core running, busy and stopped. Keep the shared lock until an offline read finishes.
- **Installation.** A process can die before the first schema commits or while a later save grows the database. [Exercise both](../deploy/test_activation.py) through the installed launcher. Require a usable first launch or the last committed note and its backup. On direct Core restart, check the first read before any client writes.
- **Drafts and navigation.** Closing, switching and tree commands must wait for pending edits. Check [failed saves, focus, selection and scroll](../desktop/pages.test.mjs) in the running editor. Wait for the next action to be enabled even after an error disappears.
- **Provider actions.** Preserve a confirmed launch or send when the next local write fails. [Replay a creation request](CLI.md) by its original ID. After an uncertain send, inspect queue and history by client ID before acting. Verify the active thread before focusing a terminal, including after a native switch.
- **Background work.** A saved claim can outlive the process that created it. Exercise [one notice after restart](../tests/wake/offline.mjs) and [journal attempts](../tests/journal.rs) that finish after pause or explicit resolution. Late results must respect the current owner.
- **Shutdown.** Test Ctrl+C in a separate process group with a pending edit, a veto and retry. [Tray checks](../tests/wake/tray.py) cover orderly Core shutdown with a live editor. A visible window alone cannot establish storage readiness.
- **Journal settings.** The original shutdown check lost a receipt after commit. Killing the writer before commit or letting it time out left automatic reviews enabled after exit. [Electron checks](../desktop/pages.test.mjs) now require a close veto, a visible decision even after switching panels, and no second write when the pause already committed.
- **Real use.** [The friction log](FRICTION.md) still calls for a morning with named terminals, external page refresh and interrupted watches. Disposable tests cannot establish whether those interactions feel right.
