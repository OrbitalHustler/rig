# Local deployment and recovery

For the Linux personal beta, use a trusted, case-sensitive local filesystem and Python 3.10+ at /usr/bin/python3. This bootstrap ships no release.

Run `./deploy/install.py` once from the source tree as the intended user. It installs under `~/.local` and writes `applications/dev.rig.Rig.desktop` under XDG_DATA_HOME (default `~/.local/share`). The KDE entry uses an absolute command and a copied icon. Use absolute paths or an existing PATH containing `~/.local/bin`. No shell or desktop settings change. Use ordinary absolute home paths, including spaces. The installer rejects characters that would need special menu escaping.

| Command under ~/.local/bin | Purpose |
| --- | --- |
| `Rig` | Open desktop, also used by KDE |
| `rig` | CLI, retaining the caller's working directory. Herdr sidebar and saved Codex restore commands use the selected release’s `rig-core` |
| `rig-deploy` | Independent launcher and recovery program, also the target of the two relative links above |

Use one installer at a time with stable, trusted parent directories. Retry the same installer after interruption. It accepts identical files and refuses conflicts. Changes to the bootstrap itself require separate deliberate maintenance. Never reinstall it during a release switch.

The stable dispatcher must support the release-local launcher. Review that bootstrap update separately before the first switch. Stage and rollback leave the installed dispatcher unchanged. With deployment and sidebar development idle, review the difference between the installed regular file and the trusted checkout’s `deploy/rig-deploy`. Keep a backup and stop if you find unexpected local changes. From the checkout root, replace only the dispatcher atomically on the same filesystem.

```sh
(
    set -eu
    bin="$HOME/.local/bin"
    tmp=$(mktemp -d "$bin/.rig-update.XXXXXXXX")
    cp -p "$bin/rig-deploy" "$tmp/previous"
    printf 'Dispatcher backup in %s/previous\n' "$tmp"
    install -m 0755 deploy/rig-deploy "$tmp/new"
    mv -T "$tmp/new" "$bin/rig-deploy"
    cmp deploy/rig-deploy "$bin/rig-deploy"
)
```

Rebuild any incomplete release from its committed sources. Updating the dispatcher leaves retained builds, selection and command links intact.

## Start and check Core

Open **Rig** from the menu or run `~/.local/bin/Rig` once after login. The launcher selects the active release, opens or focuses its editor, verifies Core and exits. A second click during a close waits for the editor to exit or veto the close. A window that lacks storage can still receive focus. Window placement is up to the compositor.

The installed runtime requires a systemd user manager. One transient service per profile handles [waits and automatic journals](WAKE.md#installed-core-on-linux) even when the editor is closed. There is no login autostart. Open Rig before restoring saved Herdr terminals. The CLI and sidebar never start Core. A terminal saved with a release-specific command may need reopening from the Rig page. To stop the editor and service together, use [Quit Rig Core](WAKE.md#rig-core-in-the-kde-tray).

Check `~/.local/bin/rig core status --profile "$profile"` with the physical absolute directory. Success identifies the verified owner at that instant. If the journal shows **Core unavailable**, its saved setting remains intact. Check incidents, correct the cause, then reopen Rig to retry the service. An existing window can stay open.

The lower-left incident button opens a history of failures, interrupted runs and recoveries. Dismiss a resolved incident there or open the profile's `logs/` folder. Each component appends short event records to `core.log`, `desktop.log` or `launcher.log`. These are lifecycle events without note contents, transcripts or raw stderr. A failed final desktop log write also triggers a best-effort warning through `notify-send`.

## Iterate on the Herdr App sidebar

Run `rig-deploy dev herdr` from the checkout root or a worktree with a confirmed local release and an adopted sidebar. Edit [the mod](../desktop/sidebar/README.md) in that checkout. The watcher checks the saved files with `herdr-app check` and exchanges the complete directory on success. A rejected edit keeps the last working copy. Save a correction to retry. Herdr App reloads it in the running window. Check `herdr-app status` for runtime errors and inspect the result. A visible sidebar alone can be an older version.

Press Ctrl+C before a deployment or rollback. The watcher holds the release lock and leaves the last preview installed when stopped. Run `rig-deploy` to publish local main again. It packages the sidebar from the same commit as the desktop. A normal rollback publishes the previous release’s sidebar. A failed trial leaves the existing mod alone. If the installer dies between confirming the release and publishing its sidebar, the previous sidebar stays until the next explicit deployment or rollback. Opening Rig preserves local previews. Stage and emergency restore do not publish a mod.

The optional target is `~/.config/herdr-app/mods/rig-side`. First back up the whole personal clone outside the mods directory. Check for personal edits and move any customizations you want into the repository. Adoption requires the nine runtime files, `source.js` and an empty regular `.rig-managed` file. The two editor support files generated by Herdr are optional. Only opt in when Rig may replace the entire directory. The dispatcher generates `source.js` pointing at the installed `~/.local/bin/rig`. Keep layouts and other settings separate. With no clone the desktop can deploy independently.

## Deploy local main

From inside the trusted repository run `~/.local/bin/rig-deploy` without arguments. Use a desktop with the Linux control protocol and storage health support. Use Linux with pidfd support and Python with SQLite 3.37 or newer. Allow space for retained builds and database backups.

Choose one stable profile per installation. Export `RIG_PROFILE_DIR` with the physical absolute path for an existing profile. Otherwise the dispatcher uses `rig` under absolute XDG_DATA_HOME or the default `~/.local/share`. Rig rejects symlinks and parent traversal. Checkout files do not influence the default. Use the same environment for the KDE launcher and every switch. Managed desktop launches refuse a different profile. CLI arguments and working directories remain independent.

If a crash interrupts a write, open Rig normally. Under the exclusive profile lock, Core checks a private copy of the database and rollback journal before recovering the originals. Allow space for that pair in the temporary directory. If startup fails, keep both files together and check the error before retrying. Never delete the journal to force an open.

The dispatcher holds a nonblocking writer lock from staging through confirmation. Retry a busy writer later. You can keep editing during the build. A switch first drains the editor, including unsent replies. For an uncertain send, check the queue and history with its original client ID. Never resend to repair a missing receipt.

1. Stage the committed local main and check the candidate’s `rig-core schema`. Check the adopted sidebar before disturbing an open editor.
2. Drain edits, unsent replies and layout. A veto, unverifiable lock holder or lost acknowledgment stops the switch. Check the window. After a confirmed close, stop Core and its pending retries. The service has up to 180 seconds to drain.
3. Hold exclusive profile access through confirmation. Have `rig-core backup` make a private SQLite backup under `~/.local/opt/rig/backup-*.sqlite` and run `integrity_check` on it. Keep the printed path. The copy covers committed database changes through the drain. For profiles with app storage, keep the paired `backup-*.sqlite.apps` directory alongside the database backup. It contains the installed releases and per-instance data. Other external files and later edits are excluded.
4. A temporary systemd user unit starts the candidate Core on a copy of that backup, or an empty file on first install. [Rust storage](../desktop/src/versions.rs) migrates the copy. The trial has no automatic jobs, tray or provider calls. A headless editor must read the pages and report a loaded view through its own control socket while the same Core owns storage. Require a drained editor and successful exits from both processes, then discard the copy.
5. Confirm the release by replacing the selection record once. Publish the sidebar if adopted. Open the original profile normally and verify the editor, Core and database version. The installed editor must answer a fresh health probe. Closing it before that reply leaves startup unconfirmed. The selected build applies its transactional migration on open. Only this real session can resume automatic journals and saved waits.

## Check or recover

Run `~/.local/bin/rig-deploy status` after interruption or a lost reply. It shows retained, active, previous and pending IDs even when binaries are missing. It exits nonzero for missing or damaged selection, missing required active files or pending work. It does not probe or launch. Previous is a build ID and can represent the same commit.

Run `~/.local/bin/rig-deploy rollback` to switch to the previous confirmed release. Successful rollback swaps the two release IDs. Check status before repeating. The desktop closes during the drain and background work pauses while Core changes.

- **Compatible database.** The launcher checks the target with `rig-core schema` before closing the editor. If the target supports the database version, rollback keeps all edits.
- **Newer database.** Rolling back requires the pre-migration backup. The launcher saves the current database too. It prints the backup time in UTC, page IDs that will disappear, revert or return, and the path to the current copy. Restoring loses **all database edits since the backup**, including journal entries, conversation links and layout changes. App code, pins, pending requests and board data revert together. A backup from before app support selects no apps. Other external files and provider sessions stay in place. Only type `RESTORE` followed by the exact backup filename shown if you accept that loss. Declining leaves the database and release selection unchanged. A missing compatible backup stops the switch.
- **Before confirmation.** A failed trial leaves the old selection and database in place. Rig tries to reopen what it closed. After interruption, open Rig normally. If the first install never selected a build, run the installer again.
- **After confirmation.** The new release stays selected even if the first real open fails. Keep the backup and check status. Reopen Rig to finish startup or use rollback. Rig never silently discards edits to repair a failed open.
- **Interrupted restore.** Only an explicitly approved downgrade replaces the database. Pending means a restore needs attention. Check status and use `rig-deploy rollback` to finish with the chosen target. Existing pages keep their numbers and new ones skip numbers assigned since the backup. A retry syncs the profile directory before selecting the release, even if the database was already replaced. Keep both backups.
- As a last resort after verifying all windows are closed and database compatibility independently, use `~/.local/bin/rig-deploy restore ID`. This manual release selection clears pending state, the managed profile and verified history, including the backup reference. It never invokes the product or switches a running Core. For an installed session, use [Quit Rig Core](WAKE.md#rig-core-in-the-kde-tray) first. Check status before opening Rig manually.

## Stage committed local main

From inside the trusted Rig repository run `~/.local/bin/rig-deploy stage`. Use the installed dispatcher with stage support. Running the source file directly would derive a different installation root. Staging never updates the bootstrap.

Use Linux x86-64 with glibc 2.28+, procfs, executable /tmp, Git, the pinned Rust toolchain, Node 26, npm, unzip and Electron system libraries. Use trusted absolute PATH entries and warm caches for Cargo, npm (`npm config get cache`) and Electron (one matching zip under `$XDG_CACHE_HOME/electron/*/`, defaulting to `~/.cache/electron`). The frozen Cargo build, offline npm ci and checksum-verified Electron extraction fail on missing inputs. Committed code and build tools run as you. Use only trusted sources.

Stage prints the full local main commit, builds its regular files privately and runs that commit’s [desktop check](../deploy/preflight.mjs) with the assembled release twice headlessly. Both launches must show Conversations. The check creates a note in a temporary profile and selects its restored tab on the second launch. It requires exact text and two clean shutdowns. A successful run prints the retained ID (commit plus random suffix). It does not activate, restart, migrate your profile or establish compatibility.

Staging syncs the release tree and its parent directories before confirming success. Selection flushes the new record before replacement and syncs the directory afterwards. If confirmation fails, check status for the ID before retrying. Private scratch may remain under /tmp or beside releases. A first install has no selection until deployment or manual restore.

## Contract for staging and health checks

Under `~/.local/opt/rig`, reserve `rig.png` for the menu and `active` for a single LF-terminated JSON record of active, previous, profile, migration, pending and operation. Manual selections use one ASCII release ID followed by LF. Use 1 to 128 characters, starting with an ASCII letter or digit and continuing with letters, digits, dots, underscores or hyphens. The [launcher](../deploy/rig-deploy) checks required paths and executable permissions. Each immutable `releases/ID/` contains the following real files and complete directories.

```text
node_modules/electron/dist/    entire distribution including executable electron
desktop/                       runtime .cjs modules and rig.png
desktop/sidebar/               owned Herdr App runtime files
target/desktop/                index.html and built renderer assets
target/debug/                  executables rig and rig-core
```

Keep runtime CommonJS files directly under `desktop/`. Use lowercase letters and digits in hyphen-separated words, starting with a letter, followed by `.cjs`. Stage copies every such module from the snapshot, including `journal.cjs` and `journal-keeper.cjs`. Reserve the words `test`, `tests`, `spec`, `specs`, `fixture`, `fixtures` and `config` for excluded files. Name non-runtime files accordingly, use dotted suffixes like `.test.cjs` or `.config.cjs`, or keep them elsewhere. Stage does not trace imports or discover nested modules. Launch and rollback still require only `main.cjs`, `core.cjs`, `preload.cjs` and `profile.cjs` among these modules.

Stage publishes a complete directory by atomic rename to a fresh ID. Each invocation resolves one selected tree. Keep retained releases intact because workers and terminal commands can still refer to their absolute paths.

After `mise run desktop-build`, run `python3 -B deploy/test_launcher.py`, `python3 -B deploy/test_activation.py` and `node --test deploy/session.test.mjs`. These use disposable homes. With desktop-file-utils installed the first also validates the menu file. The last opens real headless Electron, interrupts Core and checks the journal and saved note without a provider.

## Linux desktop control

The running Electron main process listens at `PROFILE/.control/desktop.sock` (Unix stream). Use stable trusted local paths and the same trusted user. Check that .control is a real directory owned by that user with mode 0700. For long paths connect relative to that directory. Verify SO_PEERCRED uid and pid before sending. A stale socket or unavailable control tells you nothing about whether the profile is in use.

Send one UTF-8 JSON object (maximum 65536 bytes), then `shutdown(SHUT_WR)`. Read one JSON object through EOF. Use a fresh connection and random 32 lowercase hex digit nonce each time. Bound the entire operation. Main allows two seconds for input, storage probe and renderer response, then up to fifteen seconds for a drain reply.

```json
{"op":"probe","profile":"/home/me/data/rig","release":"/home/me/.local/opt/rig/releases/r1","nonce":"8d400b149a8a432aa01889513768270d"}
```

Require all request fields echoed exactly, plus numeric `pid` matching the peer, per-launch UUID `instance` and `status`. Use physical absolute paths. Release is the parent of desktop fixed at startup. For activation require the newly launched process and immutable staged tree. A development checkout reports its own directory. Only `healthy` confirms this probe read pages and conversation summaries through the editor's current Core connection and a fresh renderer task saw the loaded view. An empty probe reply can mean the two seconds elapsed. Retry probes with fresh nonces against the same peer within the startup deadline. Probes never start Core. The editor reconnects automatically when Core returns. Read success makes no prediction about future saves.

To close, send `op` equal to `close` with the same paths, fresh nonce and the observed `instance`. Pin the process with pidfd before submitting and verify the peer again. Require both `drained` (edits and layout saved, window connection closed) and observed exit. A `veto` leaves the window open for recovery. Stop on `unavailable`, invalid or missing reply, mismatch or timeout. A submitted close may finish after disconnection. Never force exit or infer success. Recheck selection under serialization before acting on a result.

After `mise run desktop-build`, run `node --test --test-concurrency=1 desktop/control*.test.mjs` for disposable Electron checks using the [Python client fixture](../desktop/control.py).

## Running from the checkout

`mise run desktop` starts the checkout's Core and stops its own child when the app exits. An existing Core keeps its lock. **If saving fails, use Retry and close normally.** A second Ctrl+C can force the task to exit and lose fresh edits. To keep using Ctrl+C after a veto, build first and start Electron directly with the same profile selection.

```sh
mise run desktop-build && node_modules/electron/dist/electron desktop/dev.cjs
```

From the checkout, run `./deploy/rig-release` to rehearse, back up, scan, activate, verify and push committed main. A downgrade still asks before replacing data. After a refused push check both tips, then rerun the same command on unchanged main. The live chat trial remains manual in a new conversation of your own.
