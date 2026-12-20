# Rig architecture

Use this map to distinguish implemented behavior from proposed boundaries. When a boundary lands, link its owner and the test that protects it. The [roadmap](PLAN.md) sets scope.

## What exists today

The [desktop](#desktop-beta-decision) stores local Markdown pages and links to native local Claude Code and Codex sessions. The disposable browser chat and exploratory mockups remain separate. Linked conversations are proposed.

| Current code | Responsibility | Evidence |
| --- | --- | --- |
| [Rust server](../src/main.rs) | Loopback HTTP, WebSocket admission, temporary workspace and Linux process cleanup | [Browser scenarios](../tests/chat.spec.ts) |
| [ACP client](../src/chat.rs) | One in-memory session, modes, streaming, permissions and cancellation | [Simulator](../scripts/agent.mjs) and [fixture tests](../scripts/agent.test.mjs) |
| [React chat](../web/main.tsx) | Render snapshots and retain drafts until admission | [Browser scenarios](../tests/chat.spec.ts) |
| [Local checks](../mise.toml) | Formatting, types, lint, tests and [staged checks](../scripts/files.mjs) | [Staging fixtures](../scripts/files.test.mjs) |

The chat loses history on restart. Its process ownership and Agent Client Protocol (ACP) transport belong to that experiment. Evaluate reuse against the new lifecycle requirements.

## Desktop beta decision

Use Electron for a dedicated window with a consistent Chromium editor. Keep the application logic in a separate Rust executable so page operations remain usable independently of the window. The [local outliner](PLAN.md#complete-the-daily-workflow) uses this boundary.

| Owner | Responsibility |
| --- | --- |
| React and TypeScript, built by Vite | Page tree, tabs, title search, navigation history, drafts and save feedback |
| CodeMirror 6 | Edit Markdown text, starting with source editing |
| Electron main process and preload | Own the window and Rust child, expose only the required page and conversation operations through a narrow bridge |
| Rust core | Validate operations, assign stable identities and persist pages, tree order and workspace layout in SQLite |

Electron starts one persistent Rust child for page operations. Send one JSON message per line through its standard streams. Correlate replies with requests by ID. Reserve standard output for replies and standard error for diagnostics. Keep serialization at the edge of Rust so page logic can be tested directly. Avoid a second authoritative copy of the notes on disk.

Show Saved only after a committed write. Preserve drafts when a save fails or the child exits. Resolve pending edits before ordinary shutdown and ensure the child exits with the app. The renderer has no direct shell, filesystem or database access.

The [editor](../desktop/app.tsx) forwards edits synchronously to the [workspace](../desktop/workspace.ts). The live page object is the latest revision. The [draft queue](../desktop/drafts.ts) serializes writes across page IDs and only clears the exact acknowledged revision. Failed drafts stay available until retry while other pages continue saving. Switching or closing a tab leaves the queue intact. Tree writes and window close freeze editing and drain the queue first.

The renderer keeps one mounted Markdown view. On leaving a page, React retains CodeMirror's immutable state and scroll snapshot by page ID and destroys the view. Reopening uses the same state, including through tab close and subtree restoration. Only edits reach the draft queue. Restart clears this in-memory state. The [page design](PAGES.md#markdown-editing-history) defines the boundary for future agent edits.

[Navigation](../desktop/navigation.ts) tracks tabs, selection, collapse and session history by ID. [Quick open](../desktop/tab-bar.tsx) and tabs use the same live pages, including collapsed descendants. Deletion prunes history and hides tab slots until undo. Schema version 3 adds a single layout snapshot of tab IDs, selection and collapsed IDs. After a successful load, normal close writes this snapshot through Rust before acknowledging shutdown. Failed layout writes veto close. Missing snapshots start at the first root.

[Electron main](../desktop/main.cjs) locks one profile and owns the [child](../desktop/core.cjs). The [preload](../desktop/preload.cjs) exposes page operations and the close handshake. A lost child rejects the outstanding request. The next foreground operation starts a new child after the old one exits. Background reads skip a missing child. The [Rust protocol](../desktop/src/lib.rs) calls the [SQLite store](../desktop/src/pages.rs), which recognizes retried creates by token. [Desktop scenarios](../desktop/pages.test.mjs) exercise these boundaries.

The [store](../desktop/src/pages.rs) upgrades flat and parent-only databases in one transaction. Schema version 2 initializes sibling positions from the previous ID order. The store validates ancestry and the destination sibling before moving a branch. It marks each deleted subtree with a sequence number, preserving links and positions. Undo restores only the latest group. A later deletion of a parent leaves earlier deleted descendants in their original group.

The [tree controls](../desktop/page-tree.tsx) use [ordered rows](../desktop/tree.ts) for drag destinations, keyboard commands and the next visible selection after deletion. The [workspace](../desktop/workspace.ts) drains edits before changing the tree and publishes the committed result before accepting the next command. While a structural result is uncertain the editor stays frozen. With one writer, retrying the same absolute move or delete/restore ID is safe. Creation keeps its token and parent together for replay. [Desktop tests](../desktop/pages.test.mjs) cover upgrades, duplicate names, failed writes, undo, restart and concurrent profiles.

## Local Claude conversations

The [page controls](../desktop/conversations.tsx) use the same Workspace drain as tree commands. Electron holds a single-use preview until Start. Rust derives `nodes/<page-id>/` from the active profile beside pages.sqlite. Preview creates the directories on demand and resolves CCAM there. Start revalidates the live page, directory and account. Rig rejects symlinks at the database and both directory components. This assumes local profile files are not maliciously swapped during an operation. The renderer receives the account name. [Filtered commands](../desktop/src/conversations/command.rs) use Linux close_range with CLOEXEC to prevent inherited profile files and IPC pipes reaching native processes. Commands run with a limited environment and fixed executables under `~/.local/bin`. The user’s local binaries, shell and profile configuration are trusted.

Schema 5 dropped the obsolete page folder preference. Schema 6 copies all previous links as Claude, including uncertain launches, nonces and pins. The unique native key is provider, canonical configuration root and session ID on the local host. The [conversation store](../desktop/src/conversations/mod.rs) associates a Rig UUID with a page ID and freezes the working directory, account and canonical config root. The provider determines how to resolve and verify that session. Only a fresh committed insert authorizes background launch. The [Claude adapter](../desktop/src/conversations/claude.rs) reconciles the unique launch name with the native inventory and binds the full session UUID within that root. Check never retries launch. Claude Code 2.1.353 refused a fresh offline workspace even with `--add-dir`. Only exit 1 with empty stdout, the exact path-specific trust diagnostic and verified inventory without that launch name lets Rig discard the unbound attempt after dispatch. Rig reports a rejected grant and never retries automatically. Other receipt failures stay uncertain. The current short job ID is only a selector for native attachment.

After the unique insert and before dispatch, the [Claude trust adapter](../desktop/src/conversations/claude/trust.rs) ensures `projects[absolute nodes path].hasTrustDialogAccepted` is true for the resolved CCAM account. Start grants trust across current and future pages and restores a removed grant on the next launch. Preview, Check and Open skip this step. The account is rechecked before dispatch. Trust may persist after failure. A definite setup error clears only the matching unbound attempt.

On Linux Claude Code 2.1.353 used `.config.json` if present, otherwise `.claude.json` in the explicit config root. Rig uses the observed sibling `.lock` directory, checks the original again and atomically replaces changed settings with a private file. It declines linked, oversized (over 16 MiB) or malformed input. A busy lock stops launch. Interruption can leave a lock and an uncertain row. This assumes cooperating local writers and stable CCAM configuration. The offline test checks two new pages with only their parent trusted.

[Herdr App](../desktop/src/conversations/herdr.rs) opens a local space on first use. A committed attempt nonce allows one attach helper to record its terminal and process identity before it verifies the profile and live session and execs CCAM. Rig checks the original command, terminal creation, foreground process, native selector and pane before reuse. If the operating system refuses to start the creation command, Rig releases only the matching unpinned attempt for another explicit Open. A missing acknowledgment after dispatch leaves the attempt pending. A confirmed process exit permits explicit reattachment. Rig never owns the Claude service or Herdr App window. Neither a successful focus command nor a surviving shell establishes a live session.

[Desktop tests](../desktop/pages.test.mjs) simulate failed replies, profile changes and concurrent recovery. The [offline compatibility test](../desktop/native-smoke.py) exercises Linux Claude Code 2.1.353, CCAM 0.13.6, herdr-app 0.1.21 and hc 0.1.23 with isolated native sessions. In this setup `--bg` ignored `--session-id`. In a paired test `ccam run temp attach <sessionId>` rejected the full UUID and `ccam run temp attach <id>` accepted the inventory’s short ID. Native attach could restart a stopped job. Rig declines known stopped sessions. Concurrent changes during final native selection remain possible.

## Local Codex conversations

The [Codex adapter](../desktop/src/conversations/codex.rs) connects to the default shared daemon at `~/.codex/app-server-control/app-server-control.sock` over a Unix WebSocket. It checks the canonical home returned by initialize, matches request IDs and bounds frames, messages and operation time. The home scopes the thread. Account changes within that home are outside Rig's control.

[Socket acquisition](../desktop/src/conversations/codex/daemon.rs) can request native daemon startup for Browse, Link, Preview, Start (including fresh CLI creation), Open and its resume helper. Check, replay, attachment verification, activity, messaging and identity lookup only connect. A missing or refused Unix connection permits one launch attempt. A live managed PID, obstructed socket, failed handshake or RPC error never authorizes replacement. Rig retries only socket acquisition within the request budget. It assumes stable trusted executable and home paths.

Rig runs `~/.local/bin/codex app-server daemon start` once through the filtered command boundary with the canonical default home. Codex owns package selection, installation, updates, concurrent starts, the control symlink and process lifetime. Rig waits for the socket if a matching managed PID is already present. A command timeout ends the launcher wait and reaps the launcher. Native work may continue. The [offline recovery check](../tests/workflow/recovery.mjs) exercises native version and stop, including after desktop exit.

Preview displays the home and managed directory. Start rechecks both, then uses the same committed insert as Claude. Before reservation the adapter checks the executable (desktop sibling or invoking CLI) and reads the effective developer instructions for the directory via `config/read`. Only the winner sends `thread/start` with the directory and those instructions extended with [Rig guidance](../desktop/src/conversations/codex/guidance.md). The override replaces the native directive, so Rig preserves its text. This assumes stable local configuration and trusted installation paths. No files are installed in the workspace. It checks the root thread ID, session ID, directory and persistence flag, sets the name to `rig-<Rig UUID>`, and reads the same thread before binding. No note, page title, trust override or turn goes to Codex. A missing creation or naming receipt leaves the launch uncertain. Rig commits a confirmed ID before checking history so a timeout during that check preserves the link. Check never guesses from names or starts a replacement.

Start, Check, Open and the terminal helper verify history through the same adapter lookup. A metadata read by full ID must point to a nonempty regular rollout under the canonical Codex home’s `sessions` directory with that UUID in the filename. If the file is absent and the original thread is idle with an empty preview and the exact Rig name, one bounded `thread/read` with `includeTurns` lets Codex persist it. Rig checks the returned identity, path, name, empty turns and resulting file. Existing files need only metadata. Missing cold history blocks dispatch before reserving an attachment or contacting Herdr. This assumes a trusted local daemon and stable files. File existence cannot prove transcript integrity or prevent deletion during launch.

A saved unloaded thread can be opened. The one-shot helper records the daemon peer PID and Linux process incarnation before executing `codex --remote unix:// resume <thread-id>` with an invocation-specific thread ID title. Focus requires a loaded thread, the same daemon, pinned foreground process incarnation, exact resume command, parent shell matching the Herdr terminal, Codex status and matching current title alongside the shared pane checks. A changed daemon requires exiting the stale client. Confirmed client exit releases only the observed attachment.

**Observed on Linux with Codex 0.177.3.** The [offline scenario](../desktop/native-smoke.py) uses a disposable managed daemon, a simulated model and private Xvfb. Each Rig operation starts a fresh core. Repeated focus selected the same pane. Ctrl+D left the association intact. After forced daemon loss both a named empty thread and a thread with a simulated reply resumed under their original IDs. An independent probe found an unnamed empty thread readable from another client while loaded but absent from the ordinary list. After SIGKILL, read reported thread not loaded and resume reported no rollout. Setting the name before killing the daemon allowed immediate cold recovery. A missing UUID made native resume exit without a new thread.

**Observed with CLI 0.177.3 and managed daemon 0.157.1.** In the offline drift fixture, naming alone returned a path without a file. Native resume failed with `-32600` and left a shell on each attempt. Reading the empty history while loaded created the original rollout without a model request. After failed bootstrap the thread was unloaded, and neither a history read nor resume recovered it. The drift and matched scenarios now withhold a saved empty rollout across daemon loss, check that repeated Opens create no spaces and restore the original file for cold resume.

**Observed with CLI 0.177.3 and managed daemon 0.179.0.** A separate offline probe tested both fresh creation and an orderly replacement of 0.157.1 between Start and Open. Native resume kept both thread IDs and repeated Open focused the same terminals without adding spaces. In a legacy fixture a named, idle thread with no file had a rollout after replacement. A second fixture first reproduced the native `-32600` failure on 0.157.1. Its file remained absent across replacement. Check and three Opens reported unavailable history and left the link and space IDs intact. The probe used local packages in a disposable home. It did not exercise the automatic updater or establish that replacement always saves idle threads.

**Limits.** Codex denied access to the process executable link and hc omitted foreground metadata. The original helper PID survives exec, but even its full command stays unchanged on `/new`. The per-client title followed the new thread. The adapter accepts the tested 29-character prefix plus three dots or the full ID only as corroboration. This assumes cooperative native clients and timely title updates. A concurrent switch can race focus. Custom title changes can prevent verification. No live account or other CLI version was tested.

### Link an existing Codex thread

The [finder](../desktop/finder.tsx) shares Quick open’s modal and selection behavior. Electron holds the page and search results for the next conversation command. [Rust](../desktop/src/conversations/codex/existing.rs) follows bounded thread/list cursors, filters saved independent threads against all profile associations and verifies the selected ID again with the same metadata read as messaging. The daemon owns the history. No thread launch, empty-history bootstrap, guidance, turn or attachment occurs. On 0.177.3 the originator could name the reader and a custom app-server client reported vscode. Neither identifies the starting app reliably.

The [Codex adapter](../desktop/src/conversations/codex.rs) checks that the thread owns its session and has no parent, subagent source or attachment. Only existing conversations may have a distinct `forkedFromId`. The picker and all later reads use the selected thread’s ID, directory and rollout. The stored import marker selects this rule for each link. Rig-created threads must remain unforked.

One immediate transaction checks the live destination and scoped session, inserts and binds a fresh key, snapshots a display label when available and records provenance in the optional schema 6 codex_imports table. A matching retry keeps the original row. Check, CLI and activity validate each imported folder independently of nodes. Even an import inside nodes cannot be replayed as a launch or opened through Herdr. See the [offline scenario](../tests/workflow/link.mjs).

### Terminal access to Codex

The [rig entry point](../src/main.rs) dispatches `whoami` and `conversation` to the [desktop library](../desktop/src/lib.rs) and `wake` to the [foreground watcher](../src/wake.rs) before starting the legacy chat runtime. The watcher invokes the same executable’s conversation commands. It owns a private [claim](WAKE.md) in the profile keyed by worker and task, published exclusively before sending a notice. The claim records intent and survives uncertain delivery. The [CLI](../desktop/src/conversations/cli.rs) requires an explicit existing schema 6 profile. Desktop alone creates and migrates the database and writes pages and layout. CLI creation shares the Rust conversation writer. The request UUID is the profile-wide Rig key. Reservation and binding keep Codex Rig keys and saved native thread IDs disjoint, including on deleted pages. The immediate transaction checks replay before pending launches and admits only a fresh active-page insert. Desktop may acknowledge the specific pending keys shown in its form. CLI never overrides that guard. A matching replay verifies the original association after releasing SQLite. Binding survives a concurrent deletion for undo.

In the [offline workflow](WORKFLOW.md), Codex 0.177.3 supplied matching `CODEX_THREAD_ID` and `CODEX_SESSION_ID` to `exec_command` without a reliable Rig profile or CLI on PATH. For `whoami` the managed directory locates a candidate profile unless the caller supplies `--profile DIR`. Both forms require the original working directory. The CLI requires one binding for that home and native UUID, shares active link checks with messaging and releases SQLite before verifying active thread metadata and rollout. Environment values are cooperative hints, never authorization.

Desktop owns profile initialization and versioned migrations. The first named CLI reservation creates the optional `conversation_names` table and writes the label by Rig UUID in the same transaction. Schema 6 profiles without the table remain valid. Both lists check for the table and read the rows in one snapshot. A replay never renames a worker. Native naming and selection are independent of labels.

[Workspace](../desktop/workspace.ts) polls only summaries once a second. Main skips busy reads and lets one foreground request wait for a read on the same child. Polls leave previews intact. Workspace ignores failed or superseded snapshots and updates only the conversation array, including during a failed draft. The [desktop tests](../desktop/pages.test.mjs) exercise close during a blocked read.

The page-keyed [rows](../desktop/conversations.tsx) sample activity separately while visible. Electron main runs at most one `rig-pages --activity` child, kills it after 1.5 seconds or on shutdown and waits for exit. This keeps daemon waits out of the editor queue. The [reader](../desktop/src/conversations/codex/activity.rs) drops its read-only page snapshot before sharing a daemon connection across matching bound links. It uses messaging’s verified metadata read without queues, turns or bootstrap. Each wait has 350 ms inside a 1.2 second sweep. Failed or missing samples clear the corresponding states. Only the mounted page consumes results by Rig UUID.

List and messaging keep short read-only snapshots. The [messaging adapter](../desktop/src/conversations/codex/messaging.rs) verifies an existing rollout without the desktop bootstrap, enables experimental queue calls on its own connection and attempts at most one add. Codex owns pending submissions and turns. See the [command and recovery guide](CLI.md) and [offline desktop check](../desktop/cli/offline.py).

## When a service would help

If observers must wake with the window closed, or a CLI and Herdr App need simultaneous access, consider running the same Rust core as a daemon. Compare a local socket for same-machine use with a protected WebSocket endpoint if a browser or remote client needs it. Decide who starts the service, owns writes, authorizes clients and reconciles missed updates on reconnect. Test those behaviors before switching. The beta needs no listener, daemon manager or generic transport framework.

## Ownership beyond the local slice

Rig owns the page tree, notes, tabs, associations and links. A provider owns its native session. Herdr App displays and focuses attached terminals. A terminal, a running process and a conversation can have different lifetimes.

- Give nodes stable identities independent of their names, position or directory. Tabs and conversations refer to the node even after a move. Keep pending saves tied to the intended page and revision.
- Track a Rig conversation separately from its provider, host, session identifier and optional terminal attachment. Closing a terminal must not delete the association. Reconcile an uncertain launch before trying again.
- Launch in the node’s own directory. Preserve its files across rename, move, deletion and undo. Keep every conversation’s original host, account and path.
- Leave worktree creation to future work.

## Herdr App sidebar

Target the desktop executable `herdr-app`. In the installed 0.1.21 layout, `layouts/main.json` uses the `sheet-side` mod for both halves. Its `spaces.js` handles manual moves and worktree nesting. Its `agents.js` already ranks helpers and publishes navigation order. The terminal application's plugin API describes a different interface.

The stock layout pilot uses only the native `space.new` name. The [Herdr adapter](../desktop/src/conversations/herdr.rs) puts the profile-local conversation number first, followed by the saved page title, for example `Rig #2 · Rendering`. It normalizes whitespace, strips control and bidi formatting characters, limits the title to 96 Unicode scalars and falls back to Untitled. The name travels in the local command’s JSON argument and remains in Herdr. Rig never reads it to select a terminal or updates an existing label. Reattachment into a new space takes a fresh snapshot.

In stock main, Spaces shows that name. Priority Agents gives it as little as 112 px with detail. Grouped Agents uses it in each space heading and keeps the native row detail. Ordinary agent order, idle collapse, focus and manual space order stay with Herdr. The [offline pilot](../desktop/native-smoke.py) exercises both views using real Rig links beside an active Codex with a simulated model. The [isolated sidebar preview](../desktop/sidebar/preview.py) clones main and sheet-side. Only the Spaces and Agents blocks use the clone. Its [patch](../desktop/sidebar/sheet-side.patch) keeps stock ordering, pinning, helper controls, drag, idle visibility and navigation. The [presentation](../desktop/sidebar/rig.js) adds the Rig mark and cyan background. The lists prefer an explicit pane or tab name and then a usable terminal title. They omit internal UUIDs and show a numbered fallback. Native labels are never edited.

After the one-shot claim and verified lookup, the helper updates only the same key, nonce and original pin. For Claude this records optional display evidence. A busy writer can prevent decoration without preventing attachment. Codex requires the daemon identity on disk before exec. If the write fails, the helper exits and Check can clear the ended attempt before another Open. Open and Check still resolve the full session independently. A read-only `rig-pages --sidebar <database>` query checks the original process incarnation and exact provider command. It returns the bounded page title, conversation number and matching evidence for live pins, excluding notes and account settings. Each visible list with candidate terminals refreshes asynchronously every two seconds. A failed read drops its cached matches. [Matching](../desktop/sidebar/associations.js) checks current local terminal creation, helper arguments, Claude foreground PID and selector or Codex shell and thread title, pane and space membership every render. Foreign profiles and old pins without evidence stay native. Mixed spaces decorate only matching agents. Several distinct links in a space leave the space itself native. The preview does not change native tabs or terminal text.

**Activation plan, pending approval.** Keep main and the original mod unchanged. Verify the installed version and reserve unused clone names. Clone the stock mod as `rig-side`, apply the reviewed patch and copy the two JS files and SVG. Generate `source.js` with fixed absolute paths to the reviewed Rig executable and one canonical database, never paths supplied by terminals. Run `herdr-app check` on the clone before selecting it. Record the previous layout. Clone main and change only its two list references as in the fixture. Verify status, labels, control behavior and session identity. Switch back to the previous layout to undo. Only remove the new copies after switching away. No database rollback or session restart is needed. The remaining ideas describe future work.

Use an isolated profile and copies of the shipped layout and mod for experiments. Keep the originals untouched. A clone needs deliberate comparison with upstream changes after upgrades.

**Spaces stay put.** Show ordinary and Rig-associated spaces together under their machine. Use a subtle Rig marker. Keep manual ordering, existing worktree nesting and native menus. Agent activity never reorders Spaces. Creating a note creates no space.

**Agents move with attention.** Keep one priority list for ordinary agents, individual Rig agents and optional groups. Include working agents, requests for input and unseen results that still need attention. Omit inactive history, empty branches and sleeping observers. Preserve existing pin behavior and keep keyboard order consistent with visible rows.

A node can opt into grouping. Its nearest marked ancestor, including itself, supplies a conversation's group independently of its working directory. Rank a group by its most urgent member under the native policy. Rank members within it too. Collapsing a group preserves its counts and priority. Remove the group from view when it has no relevant members.

For example, mark Authentication as a group. Implementation and Investigation sit directly below it. Security review sits under Review one level deeper. All three appear together. When Security review asks a question, the whole group rises alongside ordinary agents needing attention. Neither the page tree nor Spaces moves.

## Conversation execution and links

Treat the interface as a choice to validate per provider. A conversation may be visible in Rig, attached to a terminal or both. A background conversation does not require a visible terminal in the proposed design. Visibility in other clients, simultaneous attachment and survival after shutdown are open questions.

### Prior experiments

These are individual observations supplied before milestone 2 design. They do not establish a supported integration.

**Claude Code 2.1.353 on Linux.** A disposable `--bg` session using a personal CCAM profile and real Haiku loaded a mod via `--plugin-dir` without a development channel prompt. The mod read random codes from an external temporary file. `$.prompt.submit` started turns on the same session both idle and natively attached with `claude attach`. Stop hooks and the terminal confirmed exact replies. An unsent draft survived. File polling was a test fixture. A custom channel worked interactively after consent but produced no second turn in background mode.

`$.session.send({to:{sessionId},text})` reached a separate idle native background session without the mod. Its reply was verified without another sender turn. A sender with all tools disabled failed. A fresh sender with SendMessage and ListAgents enabled succeeded. Test each independently before assuming either is necessary.

An isolated `--bg --resume` made a copy of an already live session. A stopped session resumed under the same ID. A bare binary previously appeared logged out. Verify the profile at launch and attachment, and distinguish live attachment from recovery.

**Codex CLI 0.177.3.** With an isolated app-server and simulated model, a second client using `thread/resume` after the first turn saw live events. Reconnecting recovered history. A busy thread ran a queued turn next. An unloaded thread stayed asleep after queue acceptance until resume was requested. Acceptance alone proves no reply. Verify shared daemon and native terminal behavior separately.

In a local Codex experiment, a CLI message queued by thread ID reached an active terminal conversation launched with `--no-daemon`. A separate Python SDK client could not steer that turn and reported an unknown thread. The interactive shell alias also added `--no-daemon` to the sender, which the queue command rejected. This establishes one successful delivery path. It leaves general session control, live event access and provider parity unverified.

### Proposed links

A [link](CONVERSATIONS.md) holds the relationship, trigger, instructions and allowed actions. A durable helper can use a temporary provider fork for each run. Keep the source point, run outcome, retained context and processed position distinct. Verify isolation of side effects as well as transcripts. A fork sharing a checkout can still change the original agent's files.

Keep remote paths, credentials and private history on their owning host by default. Make cross-host access explicit. A provider-specific limitation should be visible before launch.
