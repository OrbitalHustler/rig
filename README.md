# Rig

Rig is a desktop workspace for notes and coding agents. Start with a page, launch a conversation, then bring in an investigator, reviewer or journal keeper when the work calls for one.

The Linux app stores Markdown pages locally and opens Claude Code and Codex conversations. In Rig you can [delegate between Codex conversations](docs/CLI.md#delegate-to-another-conversation), [request a completion notice](docs/WAKE.md) and keep a [journal](#keep-a-codex-journal-with-the-window-closed). `mise run dev` runs the earlier [ACP chat prototype](docs/archive/RUN.md).

## Try the desktop

With the Linux tools below and a working Chromium sandbox, run `npm ci` once and `mise run desktop` to build and open Rig. The first build downloads the pinned Electron binary and Rust dependencies. Later launches can run offline. Rig stores notes in `pages.sqlite` under `$XDG_DATA_HOME/rig`, falling back to `$HOME/.local/share/rig` when XDG_DATA_HOME is unset, empty or relative. Keep these roots stable and outside the checkout. Use absolute paths without `..` components for the selected root or override.

Use `RIG_PROFILE_DIR` to choose another physical directory. The desktop never searches the checkout. Each new managed conversation has its own `conversations/<rig-uuid>/` folder in that profile, regardless of its page links. Existing conversations keep their folders, including `nodes/<page-id>/`. Imported conversations keep their absolute working directories.

Do not modify, move or restore the [profile](docs/ARCHITECTURE.md#profile-location) while Rig runs.

To try a fresh profile and reopen it after closing the window, use the same directory both times.

```sh
profile=$(mktemp -d)
RIG_PROFILE_DIR="$profile" mise run desktop
RIG_PROFILE_DIR="$profile" mise run desktop
```

Use **+** beside Pages to add a root. Hover over a page or Tab to it to reveal **Add sibling** and **Add child**. Both append at the end of their group. Type a title and press Enter to write Markdown. Click the title to rename it. Use the chevron to expand or collapse a branch. Collapsing a branch containing the open page selects the parent.

Drag a page to the top or bottom edge of a row to place it before or after that branch. Drop at the center to make it a child, or in the space below the tree to make it the last root. Right-click a page or press Shift+F10 for actions. With a page row focused, Alt+Up/Down reorders siblings, Alt+Right nests under the previous sibling and Alt+Left moves out after the parent.

Delete on a focused row removes the subtree. If the open page was removed, Rig selects the next visible page, falling back to the previous one or **New page**. Use **Undo deletion** or Ctrl+Z in the sidebar to restore deletions in reverse order, even after restart. In Markdown, Ctrl+Z and Ctrl+Shift+Z undo and redo edits on the current page. Closing the tab keeps that page’s editing history, selection and scroll position until you exit Rig.

Click a page to open or select its tab. Middle-click a row to open in the background. Use Add sibling on a node row to create a sibling. Use the wheel to scroll tabs, Ctrl+W or the × to close one. Back and Forward follow page visits across tabs for this session. Alt+Left/Right navigate outside tree rows, where those keys still move pages. **Go to anything** (Ctrl+K, Ctrl+P or **+** after the tabs) lists spaces needing you first. Type to search spaces, conversations and nodes across this computer, including Done chats and collapsed branches. Type `17` or `#17` to find an exact number first. Use the arrow keys and Enter to choose a result.

Expand **Workspaces** to see Git folders used by Codex. Uncommitted changes come first, then commits outside local `main`. **Finished** holds clean checkouts whose HEAD is reachable from local `main`. A squash merge may still show as unmerged. Select a folder here, on a node or in a conversation to see who used it, when Git was checked and **Copy path**. Checks use local Git and bubblewrap (`/usr/bin/git` and `/usr/bin/bwrap`). Rig never fetches. Discovery uses launch and command working directories, so a `cd` inside a shell command can go unseen. Older chats fill in while the list is open.

Rig opens on **Conversations**. New Codex results stay there until you choose **Done**. Use **All conversations** to find older chats. Closing the window saves your tabs, collapsed branches, open panels and reading positions. Select a restored tab to return to your work. Deleting a branch hides its tabs until you undo.

Switching or closing tabs keeps pending edits in memory. You can edit another page after a save fails. Use the page buttons in the error message to return to failed drafts. Restore storage access and choose **Retry** to save them. Tree changes and window close wait for drafts. Changes made with the [page CLI](docs/CLI.md#page-commands) appear automatically. If another edit conflicts with yours, choose **Review drafts** to keep your version as a new page or discard it. If Rig cannot confirm a move, deletion or restore, the editor pauses until you retry or reopen the profile.

With `script` from util-linux installed, run `mise run desktop-e2e` for real Electron checks with temporary profiles and screenshots under `artifacts/desktop-*/`.

### Start a local Claude conversation

Rig expects `ccam`, `claude`, `herdr-app` and `hc` under `~/.local/bin`. **RIG_PROFILE_DIR isolates Rig’s database and page files.** Launch and Open use your actual local tools and accounts. Choose **New Claude** on a page or in **All conversations**. Review the proposed folder, trust root and CCAM account, then choose **Start in background**. Preview prepares the shared parent. Start creates the individual folder and checks the account again. Moving, renaming, deleting or restoring a page leaves the folder in place. Notes stay in SQLite and Rig sends no note text.

**Start automatically trusts the profile’s entire `conversations/` directory for the selected CCAM account.** This covers every current and future folder under that root. Only put files you trust there. Before each new launch Rig checks Claude’s config and sets the grant if missing or false. Removing the grant won’t prevent the next Start from restoring it. Preview, Check and Open do not grant trust. The grant can remain if launch fails.

If the config is busy or invalid, Rig stops before launch. Let other writes finish and check the account configuration before trying again. For an uncertain launch, inspect the native list and use **Check** first.

Click a numbered Claude conversation or choose **Herdr ↗** beside Codex to open or focus its native terminal. New Herdr App spaces use a label like **Rig #2 · Rendering**. The number matches Rig’s conversation number within this data profile. Spaces and priority Agents show the name, and grouped Agents show it in the space heading. Expand Idle to see inactive agents. Herdr may shorten long titles.

The title is a snapshot when the space opens. It appears in local Herdr metadata and the creation command. Renaming the page leaves existing spaces and personal labels alone. A replacement space after detach uses the latest saved title. The old space may still be present. Rig verifies the terminal and session independently of these names.

Closing Rig leaves it running. **Check** inspects an uncertain launch without repeating it. If the native session stopped, inspect it in Claude. If the attachment ended, open again to reattach. Selecting a new conversation is a separate launch. A simultaneous external stop can race native attach and restart the same job.

For a separate offline check, build with `mise run desktop-build` then run `python3 desktop/native-smoke.py`. This copies the installed binaries into a temporary home and requires Linux bubblewrap with user namespaces, Xvfb, xdpyinfo and Mesa. The native tests expose only two system fonts to Herdr for consistent startup, readable tooltips and terminal symbols. They require `/usr/share/fonts/Adwaita/AdwaitaSans-Regular.ttf` and `/usr/share/fonts/noto/NotoSansSymbols2-Regular.ttf`. The test creates disposable sessions on a private display with networking disabled. It never submits a prompt.

To inspect native labels after the same build, run `python3 desktop/native-smoke.py --labels`. This also needs `xdotool` and the standalone `~/.local/bin/codex`. A private Xvfb display runs stock Herdr App at 1280 × 768. An ordinary Codex session in Godot uses a local simulated endpoint inside the network namespace. The script prints an `artifacts/herdr-labels-*/` directory. Inspect `idle.png`, `priority.png`, `by-space.png` and `reattached.png`. The clicks target the stock 0.1.21 desktop layout.

### Start a local Codex conversation

Use **New Codex** to start a conversation or **Link existing Codex** to browse saved conversations under `~/.codex`. Rig expects the standalone `codex`, `herdr-app` and `hc` under `~/.local/bin`. This integration uses the daemon's current configuration and account. A separate Rig profile still shares that daemon. Review the home and working directory, then select **Start Codex**. Rig saves an empty named thread without sending a prompt or changing project trust. The page body stays in Rig.

Click a Codex row to read and reply in Rig. **Send** queues the reply with the conversation’s existing permissions and can start real work. **Refresh** reads newer text. Rig saves unsent replies in the profile by conversation. Reopen the same conversation to continue writing. If a draft save fails, choose **Review replies** to copy the text or **Retry** to save it before closing.

If a send is interrupted, reopen the same profile and conversation. **Receipt unknown** keeps a private, locked copy of the reply and its IDs even when history is unavailable. Rig never resends it automatically. [Check the queue and history](docs/CLI.md#interpret-the-json) before sending again. **Discard draft** removes the local copy without canceling work. If cleanup fails after **Queued**, the message was accepted and the copy may reappear on restart.

For both new and linked conversations, choose **Herdr ↗** to resume the exact thread in Herdr App in its saved working directory. Linking alone leaves existing clients untouched. Open creates a separate client for Rig. A second click focuses that client. Rig sets the terminal title to the thread ID for that invocation so it can detect a thread switch. Closing Rig leaves the client and daemon alone. Exit the client with Ctrl+D at an empty prompt. Choose **Herdr ↗** to check for recovery and, if Rig reports the attachment ended, choose **Herdr ↗** again to reconnect. Unsubmitted drafts belong to that client.

A kept Herdr App terminal opened by this version of Rig can resume the **original** saved Codex conversation after a reboot. Start Herdr App or choose **Open** in Rig. A native switch such as `/new` stays separate. Rig refuses to focus a switched client and always targets the original on recovery. **Open** and **Check** identify restored clients. Keep the Rig executable and profile in place. If Core cannot restore the command it may leave a shell.

Run `python3 desktop/native-smoke.py --restore` after the desktop build for the offline restart test with a Rig-created thread and a linked independent fork. It uses stock hc 0.1.23, Herdr App 0.1.21 and standalone Codex 0.179.0 with a simulated model and the private display prerequisites above.

If Rig saves an ID but cannot verify history, keep the original daemon running and choose **Check**. For a still-loaded empty thread created by Rig this can let Codex persist the original history without a prompt. Open once Check confirms the thread or releases an ended attachment. If the thread is unloaded and its rollout is missing, the name and ID alone cannot restore it. Restore the original file from backup if available, then Check again. Rig leaves existing shell spaces alone.

If the shared socket is missing or refuses connections, Rig can run `codex app-server daemon start` when you browse, link, preview, start or resume a conversation. This includes fresh CLI creation. Codex manages the daemon and may install or update it as part of normal startup. Check, activity and request replay only connect to an existing server.

Closing Rig leaves the shared daemon running. Use `codex app-server daemon version` to inspect it. When all clients have finished, you can stop it with `codex app-server daemon stop`.

Exit a stale client before reattaching, even if it reconnected on its own. If the thread is missing, Rig keeps the link and reports it unavailable. An uncertain launch with no confirmed ID cannot be recovered by name. Inspect Codex before explicitly starting a separate conversation.

For offline verification, run `python3 desktop/native-smoke.py --codex` after building. This uses the sidebar prerequisites below. It mounts the installed standalone package read-only, starts a disposable shared daemon inside the fixture and uses a loopback simulated model. Inspect `codex-empty.png`, `codex-mixed.png`, `codex-recovered.png` and `codex-switched.png` in the printed directory. Use `--codex-drift` instead to exercise standalone 0.177.3 with the installed 0.157.1 Linux x86_64 managed daemon package mounted read-only. Both modes check the reported CLI and daemon versions and retry Open with a missing rollout before restoring it.

### Keep a Codex journal with the window closed

Open a bound Codex conversation and choose **Journal**. **Generate entry…** works on demand, including while paused. **Enable…** saves consent for that conversation. Rig Core checks for 5 new completed turns or 5 minutes idle with new work. The isolated keeper sends Codex an excerpt since the last published entry. Reviews can consume usage even when the keeper stays quiet. Settings from the earlier desktop-only prototype require fresh consent.

The [installed app](docs/LAUNCHER.md#start-and-check-core) starts Core for the session. Closing the window leaves Core running for automatic journals and [waits](docs/WAKE.md). Use **Quit Rig Core** in the tray to close both.

When running from a checkout, start Core separately after `mise run desktop-build`. Keep the build in place and use the same profile, Linux user, HOME and network namespace as the desktop. In another terminal run

```sh
./target/debug/rig-core serve --profile "$profile"
```

Check the checkout’s Core with `./target/debug/rig core status --profile "$profile"`. The Journal panel shows the saved setting separately from Core availability. An unavailable Core can catch up when restarted. History requires the existing Codex daemon.

**Pause** blocks new automatic reviews. Work already admitted can finish. If a setting change goes unconfirmed, the window stays open and checks the saved value. Choose **Retry pause** to stop future reviews if they’re still enabled. **Keep enabled** accepts the current setting. If the check fails, choose **Check again** or **Leave unconfirmed**. Automatic reviews may continue until a pause is confirmed.

Ctrl+C in Core's terminal requests a drain. Wait for exit before replacing the build. After a crash a surviving worker can still publish. If a review remains unconfirmed after the worker exits, inspect the journal before using **Resolve…**. This clears that attempt and leaves automation paused. Resuming or generating again may repeat a charge.

See the [isolated tests](tests/keeper/review.md#offline-verification) for scenarios without a live model.

### Develop the Rig sidebar

With the installed release and adopted sidebar, run `rig-deploy dev herdr` from the checkout root. Save edits in [desktop/sidebar](desktop/sidebar/README.md) to update the running Herdr App. Stop the watcher with Ctrl+C before [deploying or rolling back](docs/LAUNCHER.md#iterate-on-the-herdr-app-sidebar).

### Preview the Rig sidebar

After the same desktop build, run `python3 desktop/native-smoke.py --sidebar`. It creates a private Herdr App 0.1.21 layout with Rig’s own sidebar, checks the mod, exercises real local attachments against offline fixtures, switches back to main and removes the disposable home. Inspect the printed `artifacts/herdr-sidebar-*/` directory. Compare priority, dark, narrow, by-space, pinned, collision and mixed. This command does not install anything in your Herdr home.

The preview shows the saved page title and conversation number on matching live Claude and Codex attachments. Named panes or tabs and meaningful terminal titles provide the topic. Untitled conversations show **Claude #2** or their own number. The sidebar leaves older attachments without selector evidence in their ordinary style. Herdr’s native terminal, menu and tab labels remain separate. See [association checks](docs/ARCHITECTURE.md#herdr-app-sidebar).

## Find your way around

Start with the [product vision](docs/VISION.md), [page interactions](docs/PAGES.md) and [linked conversation examples](docs/CONVERSATIONS.md). The [roadmap](docs/PLAN.md) sets scope. The [architecture map](docs/ARCHITECTURE.md) distinguishes running code from design assumptions. Follow the [development instructions](AGENTS.md) for changes.

## Development setup

Use Linux, mise, rustup with the toolchain in [rust-toolchain.toml](rust-toolchain.toml), Node 26, npm and Git. Run `mise trust` after reviewing mise.toml, then `mise run setup` to install locked dependencies and set this clone's hooks path to .githooks.

- Run `mise run fmt` for changed and new Rust and frontend files. Review edits before staging. VS Code uses rust-analyzer and Biome on save with the project settings.
- Run `mise run test` for deterministic tests and `mise run check` for project-wide checks including local Markdown links. CI runs the same check.
- The hook checks staged whitespace, rustfmt, standalone Rust dbg! statements and Biome formatting and lint. Full Clippy and TypeScript checks run outside the hook.
