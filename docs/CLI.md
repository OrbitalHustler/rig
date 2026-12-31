# Rig command line

## Switch machines in the desktop

Use a noninteractive OpenSSH alias with a trusted host key. The installed desktop launcher uses Python locally. The server needs Linux x86-64 or ARM64, a kernel supporting `SO_PEERPIDFD`, a persistent systemd user manager and its own authenticated providers. Check that the user manager survives logout. The SSH bootstrap uses a shell, GNU coreutils, tar and gzip. The two Rig executables link musl and SQLite statically. Rig requires neither Node.js nor Python on the host. Isolated summaries and title suggestions use Bubblewrap and the native Codex executable. Git inspection also requires Bubblewrap. Install it at /usr/bin/bwrap or ~/.local/lib/rig/bwrap. Registration creates ~/.local/bin/rig on the server if the path is free.

The desktop release includes both server archives. For a checkout, install Zig 0.15.2 through mise, GNU binutils and both Rust targets. Run these commands from the checkout with the pinned Rust toolchain. The release build uses the frozen Cargo cache.

```sh
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
cargo fetch --locked
cargo build --locked
mise run server-build
```

Use `target/debug/rig` from that checkout or the CLI from an installed release with machine support.

```sh
rig machine add work
rig machine ls
rig machine status work
rig machine update work
```

Add stages the laptop's headless release on the selected host, starts the user service and pins the profile UUID after the first handshake. Running add again checks that registration. The picker appears in the top left when a machine is registered. Both windows switch together. The CLI's ordinary page and conversation commands continue to address local profiles.

Each connection checks the release digest. Status reports `architecture`, `installed`, `desired`, `identity`, `running` and `recoveryPending`. Update repeats the deployment check. Activation runs in a separate systemd user unit. The server verifies a backup, tests the candidate on a copy and starts the selected Core under `rig-headless.service`. Forward migrations run transactionally. A failure can switch back while the database remains compatible. Once a newer schema commits, recovery keeps the upgraded database and retries the selected version. Inspect `journalctl --user -u rig-headless.service` on the host.

Remote releases live under `~/.local/share/rig-server`. The `current` link selects a build and `profile` holds live data. The laptop keeps SSH registrations and a client ID in `~/.config/rig/machines` plus the last selected machine in the desktop profile. A remote window uses a memory-only Chromium partition. Remote notes, drafts and workspace layout are saved through Core. Unconfirmed edits can survive switching within the same desktop process. A crash before confirmation can lose them. Local profiles keep their existing disk recovery.

During local and headless release switches, installed CLI commands wait up to 60 seconds before dispatch and follow the selected executable. Already admitted commands finish before the switch. Long provider turns run independently. For a page mutation use `--request-id UUID` to repeat an identical command after a lost reply. An uncertain result includes its request ID. Reuse the same profile, inputs and agent context. A changed payload under the same ID is rejected.

Remote previews read regular files under the host profile's nodes and conversations directories up to 16 MiB. In Files, Upload file adds a non-hidden file to the selected node root. Select a file and choose Download file to save it on the laptop. Neither action replaces an existing file. Transfers are limited to 16 MiB. Pasted screenshots are stored on the selected host. Local applications, manual journal generation and journal source reads are unavailable remotely. The remote node file browser, conversation actions, summaries and journal links use Core. No profile files are mounted or databases replicated.

## Output contract

Except for the binary streams used by `rig connect` and the desktop's internal `rig machine connect`, every `rig` command writes exactly one JSON object to stdout, including on failure. Only `--help` prints plain text. Parse stdout as a single document. A list and its metadata belong to one snapshot, so `page tree` returns `pages`, `treeVersion` and `undo` together. JSON Lines is reserved for future streaming watch commands.

| Exit | Meaning | What to do |
| --- | --- | --- |
| 0 | The requested action succeeded. | Use the result. A queue receipt confirms acceptance. Check history for completion. |
| 1 | The requested action definitely did not happen in this invocation. | Read the error and correct the problem. |
| 2 | The outcome is unknown. | Check the saved state or provider receipt before retrying. Never resend automatically. |

Errors contain `error` and `outcome`. Exit 1 uses `notDispatched` or `rejected`. Exit 2 uses `unknown`. Keep any returned IDs for reconciliation. If the process is killed or the output pipe breaks, treat missing or incomplete output as unknown.

The exit code describes the command you ran. A saved [wait](WAKE.md) can succeed immediately with a result or tell the pilot to finish its turn. Herdr reads `rows` from the installed `rig --sidebar` result.

## Choose a profile

Run `cargo build --locked` at the repository root. You can list saved conversations with the desktop open or closed. Set `profile` to the existing desktop profile directory containing `pages.sqlite`. Use the [desktop profile](../README.md#try-the-desktop) you actually opened. Imported pilots always pass the profile. Rig-created pilots can omit it for team commands from their own folder.

```sh
rig=./target/debug/rig
profile="/absolute/path/to/your/open/profile"
"$rig" conversation list --profile "$profile"
```

## Page commands

Use `"$rig" page` or `"$rig" node` with an explicit `--profile` pointing to an existing absolute profile directory. All page commands require a running Core. Open Rig to start it. A missing owner returns exit 1 and `notDispatched`. The CLI never starts a service. Use numeric page IDs from `tree` or the `page` field of [whoami](#identify-a-running-agent).

```sh
"$rig" page tree --profile "$profile"
printf '# Plan\n' | "$rig" page create --profile "$profile" --title Plan
"$rig" page tree --profile "$profile" --root "$page" --depth 1
"$rig" page read "$page" --profile "$profile"
printf '\n- Review\n' | "$rig" page append "$page" --profile "$profile"
"$rig" page write "$page" --profile "$profile" --revision "$revision" < plan.md
```

For create, append, write and revert, add `--reason "Correct the sailing times"`. A verified Rig Codex agent must supply a nonblank single line. Use the original working directory. The revision records the conversation and the current turn when available. Publishing alone leaves working links unchanged. A failed identity check stops the edit. Unidentified writers appear as Terminal.

- `history ID` returns up to 50 entries, newest first. While `more` is true, use `--before REV` with the last returned revision.
- `version ID --revision N` returns the exact retained page. Intermediate saves in one sitting can be unavailable.
- `revert ID --to N --revision CURRENT` copies that page's retained title and body over the displayed revision. Use `restore` for a deleted subtree. On an uncertain result inspect history before acting again. Never repeat an append automatically.

Set `page` to the returned `id` and `revision` to the version of the text you edited. Read, create, append and write return `id`, `parent` (null for roots), `title`, `body` and `revision`. Create, append and write take exact UTF-8 on stdin through EOF. Append adds no separator. Empty input clears the body on write. Create accepts `--parent ID`. Write preserves the title unless you supply `--title TEXT` and rejects stale revisions even for identical text.

Tree, move, delete and restore return `pages`, `undo` and `treeVersion`. Pages appear in depth-first order. Each parent is followed by its descendants before the next sibling, with siblings in sidebar order. Each row contains only `id`, `title` and `parent` (null for top-level pages). Use `page read ID` for the body and revision.

Plain `page tree` lists the whole profile. Add `--root ID` to list that page and its live descendants. The selected page keeps its actual parent ID. Add `--depth 0` for the page alone or `--depth 1` to include its immediate children. Depth counts levels below the selected page and requires `--root`. A missing or deleted root returns an error.

Scoping limits only `pages`. The `treeVersion` and `undo` still cover the whole profile. You can use a scoped read's version for move or delete. A structural change anywhere in the profile invalidates it.

Creating a page changes the tree. Run `page tree` again before moving and set `version` to its `treeVersion`. Move defaults to the end of the root list. Use `--parent ID` for a child and `--before ID` to insert before a destination sibling.

Use the move result's `treeVersion` as `movedVersion`. Delete hides a whole subtree. To restore it, take `undo` and `deletedVersion` from the same delete result's `undo` and `treeVersion` fields.

```sh
"$rig" page move "$page" --profile "$profile" --tree-version "$version" --parent "$parent" --before "$sibling"
"$rig" page delete "$page" --profile "$profile" --tree-version "$movedVersion"
"$rig" page restore "$undo" --profile "$profile" --tree-version "$deletedVersion"
```

After a stale version, unknown outcome or missing reply, read the page or tree again and reconcile before acting.

## Link a running coordinator

Choose **Link existing Codex** in **All conversations** to import without a page, or on a page to link it there. Search by name, short preview, folder or native UUID. Use the arrow keys and Enter, or click a result. Compare folders and ID endings when names repeat. Hover the title for the full ID. Escape cancels. Reopen to refresh.

Rig lists saved, unarchived conversations returned by the default shared daemon, including independent forks with their own session ID. Subagents and attached threads are excluded. A fork can share its source’s name and preview. Select the fork’s UUID to direct messages and wakes to it.

Rig excludes existing links anywhere in this profile, even on deleted pages. Codex can omit empty or private threads. A folder or history file that cannot be verified also excludes a result. Times use the reported last update. The folder is the working directory Codex reports, which cannot prove an earlier location. Generic client tags can be ambiguous, so the picker may show Unknown source. Search covers the displayed metadata and preview excerpt, not full history.

Linking leaves the native client running. Rig saves an association and a short display label from the name or preview. Later native renames do not update that label. Choose **Herdr ↗** beside the linked row to resume the saved thread in its original folder in Herdr App. Rig opens its own shared-daemon client and can restore it after restart. **Check** verifies the thread and any Rig attachment. Rig cannot identify an external client’s terminal or infer whether another app will process a queue. Use the same CLI commands below for verified threads. Imported conversations can receive messages, be watched and [wait](WAKE.md) from their original folders. Pass `--profile DIR` for imported pilots.

No instructions are injected on link. Give the coordinator this command with both absolute paths filled in. Run it inside an active Codex turn from the original working directory.

```sh
"/absolute/path/to/target/debug/rig" whoami --profile "/absolute/path/to/profile"
```

## Identify a running agent

Start a new Codex conversation from desktop or the CLI. Ask it “Which Rig conversation are you in and which pages link to it?” Its [thread instructions](../desktop/src/conversations/codex/guidance.md) include an absolute command for `rig whoami` and examples for coordinating workers. Installed chats use `~/.local/bin/rig`, which follows the selected release. If old instructions name a release directory, run `~/.local/bin/rig whoami` instead. Development chats use the checkout’s own binary. Keep the built binaries together. Rig checks for the CLI before starting a thread.

In an active Codex turn, run the advertised command with `exec_command` from the original working directory. The JSON fields are `id` (Rig UUID), `home` (when visible), `nodes` (live work links), `page` (only when exactly one page is live), `profile` (absolute directory) and `executable` (absolute CLI path). A successful `whoami` also includes a `hint` for waiting. Use these values for the examples below. No PATH setup or agent-specific files are required.

Stop unless verification succeeds. A sandbox can hide the local Core process (`Rig Core process is not visible`) or deny socket access (`Rig Core socket access is restricted` or `Permission denied connecting to the Codex daemon socket`). Only these exact errors warrant requesting one-time approval for the identical read-only command in the original directory. Explain which access the check needs. Never request persistent permission. If approval is denied or unavailable, or the retry fails, report the error and stop.

Exit 1 returns an error without identity fields. An ordinary shell, conflicting native IDs, missing association or unverifiable daemon cannot establish identity. The shell environment is trusted local context. Copying both IDs of a running peer can impersonate it. This lookup grants no permissions. Codex sandbox and approval rules still apply. Guidance is supplied at creation and may be unavailable after native resume or moving the installation.

## Create a conversation

Start in **All conversations** to work without a page, or start on a page to link it there. The CLI also accepts several initial links. Use one `--node ID` per page, or omit it for none. `--page` is an alias. Quick open and tab tooltips show numeric IDs.

A conversation can live on one node and work on several. A single initial node becomes its home. Several initial nodes leave home unset. In the desktop, **Create conversation** opens a Ready draft. Choose the provider, model and effort in that chat. First Send starts the session and links the original node, even if you moved home before sending. Main identifies the primary resident. Choosing None keeps it clear until you choose another.

Run desktop and CLI under the same user account. A fresh creation can [start the shared daemon through Codex](../README.md) if needed. Replaying a saved request only checks the existing association. Save a fresh lowercase UUID for each intended conversation before invoking the command.

```sh
page=1
request=$(cat /proc/sys/kernel/random/uuid)
printf 'Keep this request ID %s for page %s\n' "$request" "$page"
"$rig" conversation create --profile "$profile" --node "$page" --request-id "$request" --name "Web UI"
```

The trailing `--name` is optional. Rig trims surrounding spaces and accepts 1 to 96 Unicode characters on one line, excluding controls and bidirectional formatting marks. Names may repeat. The first reservation fixes the label, even if a retry omits or changes it. Rig keeps it in the profile. Codex still receives only the generated native name.

A verified creation returns `id` (the request UUID), `threadId` and `nodes` (the original set of page IDs, sorted and deduplicated). Only a single link adds `page`. New threads start empty in `conversations/<id>/` under the profile. Existing threads keep their folders. Creation sends no note or prompt and opens no terminal. The desktop refreshes the rows on a Core change notification without replacing drafts. To add another conversation, repeat with a new UUID after the first binds.

Launch reservations and bindings require Core. The CLI proves read access to `pages.sqlite` and write access to the profile's empty `.control/write` file. This grant lets the CLI ask Core to change the database. An interrupted reservation can leave a pending row without launching anything.

**Retry creation with exactly the same profile, set of pages and request UUID.** A matching saved link is verified again without launching. A UUID identifies one conversation across the profile, including desktop creations. A different set of pages, provider, directory or Codex home cannot take over a saved request. Separate profiles have independent keys.

- Exit 2 with `creation: "started"` and `binding: "unconfirmed"` means Codex returned `threadId`, but Rig could not confirm saving it. Keep both IDs. Check the same request before starting another conversation. Only a verified Rig link allows messaging.
- Exit 2 with `creation: "uncertain"` can mean an in-flight start, a missing receipt or unverified history. Retry the same command to check. A missing native ID cannot be reconstructed safely. Inspect Codex and use desktop Check. The desktop asks before another start if any selected page has an uncertain launch. Starting without a page checks the entire profile.
- Exit 1 means this invocation did not start a thread. It says nothing about earlier attempts. A busy database, unavailable daemon or another pending start may prevent creation. Resolve the problem and retry the same request.
- A deleted page cannot receive a fresh launch. Deleting it after reservation leaves the thread and its receipt intact. Retry a missing creation receipt with the original request, even after restart.

## Find a conversation

The bound rows in `conversation list` include `home` when visible and `main: true` for the chosen resident. Deleting the home hides both until restoration. Work links still determine `nodes` and the single-link `page`.

Choose **Nodes** beside Chat (or **Home** or **Work on…** with no active links) to move or clear the home. Moving Main clears the old choice. Visits, authorship, pilot, directories and permissions stay unchanged. After first Send the same control starts or ends work on a node. Several nodes can be active at once. The bookkeeper can record a closed visit for a side discussion and open another stretch when work resumes. Manual choices take precedence. Done and mentions leave membership alone. Earlier visits remain searchable in All and appear on the node under **Moved elsewhere** or **Older**. Journal shows the available turn links. Node History includes entries whose whole turn range belongs to a visit. Existing links from before this release have unknown start dates.

**All**, beside Nodes, finds conversations by name, #number, node or the latest stored reply excerpt. Last activity filters by local date, including both endpoints. Search everywhere includes other spaces without changing membership. The row menu offers Check and Open in Herdr. Journal includes recorded stops, interruptions, resumptions, Done and Undo even with automatic journaling off. Click a timed line to read that turn in Chat. A row opens the same chat and journal you see on the page. Following a link to a peer on a different page opens that view. Returning to the note restores its own panel. Drafts belong to the conversation in both places.

Use a bound Codex conversation’s Rig UUID, number or address such as `rig:conversation/84` for a targeted `rig conversation` command. Rig resolves the number to a UUID before acting. Creation request IDs and saved waits still use UUIDs.

## Watch the open page

The number stays visible beside the name. Click the row for text history and a reply box. Use **Refresh** for new replies, **Herdr ↗** for the native terminal or **Check** for verification.

Core watches bound Codex conversations while the window is closed too. **Working** and **Finished** describe the current turn and its result. **Idle** means no outstanding activity in Rig, even if Codex unloaded the thread. A standalone terminal can still be working on that history. **Not checked** means Core could not yet verify the conversation. **Unavailable** means the window lost its connection or could not read the dashboard. An uncertain launch still shows **Uncertain**. To distinguish a loaded thread from a saved one, run `rig conversation status`. To verify delivery, check the receipt and conversation history.

## Use a conversation

Use the Rig UUID in `id` for scripts. Names and native Codex thread UUIDs cannot select a conversation.

```sh
id='paste-the-rig-uuid-here'
"$rig" conversation status "$id" --profile "$profile"
"$rig" conversation read "$id" --profile "$profile"
"$rig" conversation usage "$id" --profile "$profile"
```

Right-click a Codex row and select **Usage** for the same saved snapshot. Select it again to refresh. Cached input and reasoning output are included in their parent counts. A missing subset is `null`. A missing or unverifiable snapshot returns exit 1. Rig adds no separate helper or fork counts. A fork may inherit usage, and compaction, reverts or lost history can leave gaps.

Sending can start real work with the thread's existing permissions. In a Rig conversation, [send a message with a reason](#send-a-message). From a shell outside a Rig chat, save a fresh client UUID. Pass the text as one argument or supply up to 64 KiB of nonblank UTF-8 on stdin. Rig preserves newlines. You can include a short reason with `--why`.

```sh
client=$(cat /proc/sys/kernel/random/uuid)
printf 'Keep this client ID %s\n' "$client"
printf '%s' 'Which tests passed?' |
  "$rig" conversation send "$id" --profile "$profile" --client-id "$client"
```

## Read an exact range of completed turns

List native turn IDs and statuses oldest first, even when the whole transcript is too large for `read`. Choose the first and last IDs from this conversation. Use the same ID twice for a single turn.

```sh
"$rig" conversation turns "$id" --profile "$profile"
first='paste-first-turn-id'
last='paste-last-turn-id'
"$rig" conversation range "$id" --profile "$profile" --from "$first" --through "$last"
```

Both commands return `id`, `threadId` and `turns`. Discovery includes only each turn's `id` and `status`. The range includes both endpoints and every intervening turn in the same text format as `read`. Every selected status must be `completed`. A completed turn can still have `answered: false`.

Keep the returned `fingerprint` with those IDs to check the same range later. Rig saves nothing. The opaque fingerprint covers the Rig and thread IDs and ordered projected turns, including message boundaries, client IDs and phases. Later turns and omitted tool output are outside it.

```sh
saved='paste-fingerprint'
"$rig" conversation range "$id" --profile "$profile" --from "$first" --through "$last" --fingerprint "$saved"
```

Missing or reverted endpoints, duplicate IDs, reversed order, incomplete history and fingerprint mismatches return an error without text. The reader checks the current history again before returning a range. Concurrent changes can fail the read. Retry with the same IDs and fingerprint. Codex provides no atomic snapshot. Rig relies on accurate pages and stable completed items within the verified rollout.

These commands need Codex turn and item pagination (tested with 0.179.0). They request pages of 100 headers or items, with a 32 MiB total for item pages, a 4 MiB per-message limit and the adapter's 12-second budget. Exceeding a limit fails the command. Run the [isolated CLI test](../desktop/cli/range.test.mjs) with `cargo build --locked && node --test desktop/cli/range.test.mjs` after installing npm dependencies.

## Send a message

From an active Codex turn, choose a Rig number, UUID or `rig:conversation/NUMBER`. Use `up` for your current pilot or, if you have none, the person using Rig. Use `user` to reach the person directly. The destination is fixed when Rig accepts the message.

```sh
request=$(cat /proc/sys/kernel/random/uuid)
"$rig" conversation send 3 "Compare both traces" --why "Check frame time" --request-id "$request"
"$rig" conversation read
```

Save the lowercase request UUID before sending. Include a single-line reason of up to 96 characters. Omit the words to send exact text on stdin, including leading spaces and trailing newlines. Both forms accept up to 64 KiB of nonblank UTF-8. For imported chats, append `--profile "$profile"` to both commands.

`accepted: true` means Rig saved the message. The reply includes the original `requestId`, `recipient` and `delivery: "waiting"`. Replaying identical arguments with that UUID returns the original receipt. After a lost reply, check the `sent` list in the result of `conversation read`. Never resend with a fresh UUID to recover a missing receipt.

| Delivery | What is known |
| --- | --- |
| `waiting` | Rig holds the message until the recipient reads it or can take another turn. |
| `pending` or `queued` | Core has claimed the batch or Codex has acknowledged its queue entry. `clientId` identifies the batch. |
| `read` | The turn took the message, an agent collected it in a direct reply or the person opened or closed it. A proven history match also includes `turn`. |
| `unknown`, `removed` or `refused` | Check the conversation before taking further action. Rig does not automatically retry. |

An agent message can wake a waiting chat. Several messages can share one turn. A personal question appears under **Your turn**. **Reply** opens that chat with the question above the composer. Once Rig accepts an answer the question clears, even if the answer is waiting. Removal, refusal or uncertain delivery brings it back with a reason. **Done** closes a question that needs no answer. The sender’s receipt shows `closed: true` after Done or confirmed delivery of an answer.

## Delegate to another conversation

From an active Codex or Rig-managed Claude turn in its original directory, use `add` to start a team. New workers inherit the pilot’s provider. With `--name`, you can set `--provider codex` or `--provider claude` and optionally choose a model and effort. For example, use `--provider claude --model sonnet --effort medium`. Choose one form per request. Save a fresh lowercase UUID first.

```sh
"$rig" conversation add --name "Trace" --why "Measure the slow frames" --request-id "$request"
"$rig" conversation add 3 --why "Coordinate the existing trace" --request-id "$other_request"
```

A new worker inherits the pilot’s provider and visible home at creation. Inheritance creates no work link. With `--name`, pass `--node ID` to choose another home and start a work link there. You can also set `--provider codex` or `--provider claude`, `--model` and `--effort`. Adopting an existing worker leaves its home alone.

Run coordination commands from the original conversation directory. It identifies the session and holds private scratch work. Put shared deliverables in the assigned node folder (`$profile/nodes/ID`) and code in the assigned checkout. Follow existing access grants. Send its first assignment with `send`. Commands that require a fresh observation wait up to three seconds for Rig to catch up. If Rig replies `Still checking`, wait until the conversation is visible and try with a new request UUID. A confirmed refusal stays attached to its original UUID. Adding an existing conversation leaves it running where it is. The name and reason each fit on one line of up to 96 characters. Cycles are refused. If another pilot is already responsible, `approvalRequired` means Mathieu must decide in the dashboard. Check `conversation list` for the current numeric `pilot`. Without one the result goes to Mathieu.

Repeat a lost request exactly, including its UUID. A replay returns the original answer even after a pilot change. If launch is uncertain, inspect the saved conversation and its native session before doing anything else. Never issue another launch to recover the first.

A worker’s future stops [report to its pilot](WAKE.md#team-reports) even without a wait. A regular `create`, a send or a wait alone leaves reporting unchanged. To wait for named conversations or a deadline, use different request UUIDs for the message and the wait.

```sh
"$rig" conversation wait 2 3 --in 20m --request-id "$request"
"$rig" conversation read
"$rig" conversation read 2
```

For an imported pilot, add `--profile "$profile"` to `add`, `wait` and the untargeted `read`. With both a target and a profile, `read` inspects the transcript only. Supply a fresh `--request-id UUID` as well to collect the pilot’s news. If Rig reports `notDispatched` and asks for one-time access, ask to allow that exact command once.

When `waiting` is true, end the turn. An accepted wait replaces the first, even if it returns news immediately. Refusals preserve the earlier wait. Reusing the UUID replays the original answer. The first result, message or deadline wakes the pilot once with each ready worker’s latest result. Without a target, `read` returns current wait status and any ready notice. With a target it also returns the recent transcript. In an ordinary shell use `read WHO --profile DIR` to inspect without consuming results.

Existing delegation links remain navigable as history. New sends and waits are independent.

## Interpret the JSON

Follow the [output contract](#output-contract). Repeating the same send with the same ID, recipient, reason and words returns the original acceptance receipt. Reusing the ID for different work fails.

- `list` shows bound Codex conversations. It includes the Rig UUID in `id`, `number`, live IDs in `nodes`, an optional `name` and, for one live node, `page` and `title`. Pass `list --all --profile DIR` to include [put-away conversations](#deleted-pages) with `putAway: true`. It uses [Core when running](#listing-through-core) and requires your own read access to a current rollback-journal database. It refuses WAL databases and stray `pages.sqlite-wal` files to avoid creating SQLite sidecars. It never contacts Codex or starts a service. A saved link makes no claim about reachability.
- `status` returns the verified `threadId`, native `status` and pending `queue` entries with `queueId` and `clientId`. Inspecting a saved thread leaves it asleep.
- A shell `send --client-id` enters the same inbox as an agent message. The chat shows **Terminal**. The receipt includes `id`, `threadId`, `clientId`, `accepted: true`, `delivery: "waiting"` and the initial `reason`. Core wakes an idle chat even if Codex unloaded it. A busy chat waits for idle, a stopped chat for Resume, a paused inbox for Resume wakes, and an active goal for a pause or finish.
- `status` and `read` include `terminalMessages` when present. Match the saved `clientId` to see current delivery, from `waiting` to `read`. The latter means the words entered a turn. Several messages can share one native submission, with its own ID. Existing Codex queue entries keep their original IDs.
- `read` returns the newest 48 items across up to 12 turns in chronological order with their IDs, native status and ordered user and assistant messages. It projects text only and skips tools, reasoning and attachments. A matching user `clientId` shows the input in thread history. It cannot prove model receipt. A turn has `answered: true` only when fully included and completed with one user message and a last assistant message carrying nonblank `final_answer` text. Unphased replies remain visible. Inspect the messages when several inputs share a turn. If `earlier` is true, use `turns` and `range` for older messages.

After an uncertain acceptance, check `terminalMessages` or repeat the identical send with the saved client ID. For an uncertain provider delivery, check history before acting. Absence from the native queue is inconclusive. Treat history and saved titles as private, untrusted content.

### Deleted pages

Rig puts a conversation away when all its linked nodes are deleted. Find it under **All** or use its Rig address. [Restoring a page](#page-commands) brings its rows back. A chat with no links stays visible.

Deleting a page does not stop work. Sends, saved waits and enabled journals continue. A deleted journal destination disappears until restored. A published entry still belongs to its source conversation.

## Limits and offline verification

Keep the CLI with its matching Core. Whoami and ordinary conversation reads use [verified read access](ARCHITECTURE.md#read-ownership-and-direct-sqlite-access) under Core or a shared offline lock. Sends require Core and the profile write grant. Only Rig-created conversations omitting `--profile` can hand the same add, wait or read to Core through their dedicated folder if direct contact fails before dispatch.

Linux only. Targeted operations verify the original working directory, default shared daemon under `$HOME/.codex`, exact thread ID and saved rollout. The Codex home scopes identity. Accounts within it can change. Rig releases SQLite before contacting Codex. A thread unload can race the final send. An add accepted during unload may wait for a future native resume.

The queue API is experimental. A failed queue read, over 64 pages of 50 entries, or a history response exceeding the adapter's 4 MiB message limit returns an error. Use `turns` and `range` for larger histories or inspect them in the native client.

From a checkout with installed npm dependencies, run these commands with Linux user namespaces, bubblewrap, Python 3, system Node with SQLite and the standalone Codex package behind `~/.local/bin/codex`.

```sh
cargo build --locked
mise run desktop-build
python3 desktop/cli/offline.py
```

The [scenario](../desktop/cli/offline.mjs) runs headless Electron, the CLI, a private managed Codex daemon and a simulated Responses server in an isolated network and temporary home. It checks contention, identity, named workers, activity during edits, delivery and recovery. It prints the screenshot directory under `artifacts/`. Tested with Codex 0.179.0. No live account is needed.

## Listing through Core

Run the same `rig conversation list --profile DIR` command with or without Core. Keep `rig` and `rig-core` from the same build together. On Linux the CLI opens the database read-only, verifies the running sibling executable and its profile lock, then passes proof of access. Core returns one committed snapshot. The CLI accepts a complete matching receipt even after Core exits. Linux must support SO_PEERPIDFD. The entire reply including ownership metadata must fit in 1 MiB.

If the connection is refused and a shared directory lock confirms no Core owns the profile, the CLI reads locally without a transport limit. A busy owner, failed identity check, interrupted exchange or oversized reply returns an error and exit 1. There is no local retry after connecting. Check `rig core status --profile DIR` and retry after the matching Core is ready or fully stopped.

After `cargo build --locked`, run `python3 -B tests/wake/list.py` and `python3 tests/wake/status.py` as an ordinary Linux user. These tests use disposable profiles. They require no provider.
