# Local deployment and recovery

For the Linux personal beta, use a trusted, case-sensitive local filesystem and Python 3.10+ at /usr/bin/python3. This bootstrap ships no release.

Run `./deploy/install.py` once from the source tree as the intended user. It installs under `~/.local` and writes `applications/dev.rig.Rig.desktop` under XDG_DATA_HOME (default `~/.local/share`). The KDE entry uses an absolute command and a copied icon. Use absolute paths or an existing PATH containing `~/.local/bin`. No shell or desktop settings change. Use ordinary absolute home paths, including spaces. The installer rejects characters that would need special menu escaping.

| Command under ~/.local/bin | Purpose |
| --- | --- |
| `Rig` | Open desktop, also used by KDE |
| `rig` | CLI, retaining the caller's working directory |
| `rig-pages` | Stable helper path for Herdr App sidebar queries |
| `rig-deploy` | Independent launcher and recovery program, also the target of the three relative links above |

Use one installer at a time with stable, trusted parent directories. Retry the same installer after interruption. It accepts identical files and refuses conflicts. Changes to the bootstrap itself require separate deliberate maintenance. Never reinstall it during a release switch.

For optional Linux background waits see [user supervision](WAKE.md#supervise-a-disposable-profile-on-linux). Release selection and executor reload are separate manual steps. Desktop commands work without an executor.

## Move a closed profile

Use the installed dispatcher with move support and a release that understands profile aliases. Before first deployment, verify the source yourself. With a managed installation it must match the recorded profile and activation must be settled. Use trusted, stable, absolute physical paths on one local Linux filesystem. Both parents must exist. The destination must be absent, even if an existing directory looks empty. Resolve nested Git worktrees first. Inspect relative symlinks that point outside the profile. They can resolve to different files after a move.

Close the desktop normally, stop wait supervision and the executor, and pause all writers including CLI commands and work inside the profile. Keep them paused through recovery. An imported coordinator in an external working directory can stay connected. The command checks desktop control, SingletonLock and the executor lock. It cannot detect every writer. Leave the provider daemon running.

From the physical checkout root, for a legacy profile and an absolute XDG data home or the usual default, run

```sh
~/.local/bin/rig-deploy move-profile "$(pwd -P)/.rig/desktop" "${XDG_DATA_HOME:-$HOME/.local/share}/rig"
```

The dispatcher verifies schema 6 and prints a checked SQLite backup path. It exchanges the whole directory with a compatibility link in one Linux rename and updates managed selection without rotating releases. It leaves conversation history, pins and waits intact. Keep every old path and link permanently, including the checkout parent. The private `.rig-profile.json` records the profile UUID, directory inode and up to 16 previous paths. Copies, redirected aliases and cross-filesystem moves are unsupported.

After interruption, finish recovery before using Rig. The prepared marker can list the old path before it becomes a link. Keep both paths stable. If the destination is a directory and the old path links directly to it, repeat the same command to validate the move and finish selection. If the source is still a directory, repeat with the destination absent. Only if you witnessed this interrupted command and verified with `readlink` that the destination is its temporary link pointing exactly to itself, unlink that single reservation first. Stop and inspect any other obstruction. Never remove a directory or edit the marker to force recovery.

After success, clear old profile overrides for default XDG or use the new physical path in every launch environment. Deploy if needed, check status, reopen and verify saved notes and links before resuming work. Restart any supervisor with the new path.

## Iterate on the Herdr App sidebar

Run `rig-deploy dev herdr` from the checkout root or a worktree with a confirmed local release and an adopted sidebar. Edit [the mod](../desktop/sidebar/README.md) in that checkout. The watcher checks the saved files with `herdr-app check` and exchanges the complete directory on success. A rejected edit keeps the last working copy. Save a correction to retry. Herdr App reloads it in the running window. Check `herdr-app status` for runtime errors and inspect the result. A visible sidebar alone can be an older version.

Press Ctrl+C before a deployment or rollback. The watcher holds the release lock and leaves the last preview installed when stopped. Run `rig-deploy` to publish local main again. It packages the sidebar from the same commit as the desktop. A normal rollback publishes the previous release’s sidebar. A failed candidate startup leaves the existing mod alone. Stage and emergency restore do not publish a mod.

The optional target is `~/.config/herdr-app/mods/rig-side`. First back up the whole personal clone outside the mods directory. Check for personal edits and move any customizations you want into the repository. Adoption requires the nine runtime files, `source.js` and an empty regular `.rig-managed` file. The two editor support files generated by Herdr are optional. Only opt in when Rig may replace the entire directory. The dispatcher generates `source.js` pointing at the installed `~/.local/bin/rig-pages`. Keep layouts and other settings separate. With no clone the desktop can deploy independently.

## Deploy local main

From inside the trusted repository run `~/.local/bin/rig-deploy` without arguments. Use a desktop with the Linux control protocol and storage health support. Earlier builds can still be staged separately. Use Linux with pidfd support and Python with SQLite 3.37 or newer. Allow space for retained builds and database backups.

Choose one stable profile per installation. Export `RIG_PROFILE_DIR` with the physical absolute path for an existing profile, including a legacy checkout profile. Otherwise the dispatcher uses `rig` under absolute XDG_DATA_HOME or the default `~/.local/share`. Avoid symlinks and parent traversal. Use the same environment for the KDE launcher and every switch. Managed desktop launches refuse a different profile. CLI arguments and working directories remain independent.

The dispatcher holds a nonblocking writer lock from staging through confirmation. Retry a busy writer later. Keep paths stable and avoid launching another desktop or changing the profile during a switch. You can continue editing notes during the build. Before switching, save any unsent chat draft elsewhere and record the client ID of any uncertain send. Those live only in the current window. Check the queue and history before repeating a message.

1. Build and preflight the committed local main as described below. Automatic deployment also requires the disposable desktop to answer a fresh control probe and create a schema 6 database.
2. Check the target and profile. Only an empty new profile or a compatible schema 6 database is supported. The dispatcher compares the ordered columns, defaults, primary and unique keys of the three strict core tables with the supported layout. Unrelated tables are left alone. This check does not evaluate arbitrary constraints or triggers. A running desktop must confirm readiness and then drain edits and layout, stop storage and exit. A veto, unverifiable lock holder or lost acknowledgment stops the switch. Check the window before retrying.
3. After close, make and check a private SQLite backup under `~/.local/opt/rig/backup-*.sqlite`. Keep the printed path. The backup includes committed WAL data at snapshot time. It excludes external files and later writes. A backup failure can leave the old window closed. Only a reported successful backup should be used for recovery.
4. Record pending and launch the exact tree directly. Within 15 seconds require the launched PID and same-user socket peer, canonical release and profile, fresh nonce, instance and healthy loaded view. Publish the validated sidebar when adopted, then rotate active and previous. This records a successful startup, with no prediction about future saves. CLI selection stays on the last confirmed version while pending.

## Check or recover

Run `~/.local/bin/rig-deploy status` after interruption or a lost reply. It shows retained, active, previous and pending IDs even when binaries are missing. It exits nonzero for missing or damaged selection, missing required active files or pending work. It does not probe or launch. Previous is a build ID and can represent the same commit.

Run `~/.local/bin/rig-deploy rollback` to start the previous confirmed release with the same drain, compatibility, backup and confirmation checks. This works outside the repository even if the active executable disappeared. Successful rollback swaps the two IDs. Check status before repeating. No switch restores a database, deletes a release or stops a daemon or watcher.

- A definite startup failure can start the original confirmed compatible release once. If that build fails validation before launch, an intact previous build can serve instead. Even successful recovery reports the requested switch as failed. A failed recovery stays pending. No automatic retry loop runs.
- On a timeout or interruption the candidate may still be running. Pending blocks ordinary desktop launches and new deployments. Check for a window, preserve drafts and close normally. Confirm all candidate processes have exited before requesting rollback. Never force exit or assume an unresponsive socket proves exit. If a lock remains but no window appears, check for a surviving Electron process using that profile and confirm the lock owner before attempting recovery. Do not delete the lock to force a switch.
- With pending work, rollback retries an interrupted explicit rollback toward its target, or returns to the original confirmed active after an upgrade. If that build fails validation or recovery itself is pending, rollback prefers the previous build when available. Without a confirmed release it retries the pending first install. Check status and the printed errors if the target or backup failed. Resolve any schema or lock problem before proceeding.
- As a last resort after verifying all windows are closed and database compatibility independently, use `~/.local/bin/rig-deploy restore ID`. This layout-only manual override clears pending, managed profile and verified history. It never invokes the product. Check status before opening Rig manually. A manual selection cannot supply automatic fallback.

## Stage committed local main

From inside the trusted Rig repository run `~/.local/bin/rig-deploy stage`. Use the installed dispatcher with stage support. Running the source file directly would derive a different installation root. Staging never updates the bootstrap.

Use Linux x86-64 with glibc 2.28+, procfs, executable /tmp, Git, the pinned Rust toolchain, Node 26, npm, unzip and Electron system libraries. Use trusted absolute PATH entries and warm caches for Cargo, npm (`npm config get cache`) and Electron (one matching zip under `$XDG_CACHE_HOME/electron/*/`, defaulting to `~/.cache/electron`). The frozen Cargo build, offline npm ci and checksum-verified Electron extraction fail on missing inputs. Committed code and build tools run as you. Use only trusted sources.

Stage prints the full local main commit, builds its regular files privately and runs the assembled desktop twice headlessly. It creates a note in a temporary profile, checks exact text after reopening and requires clean shutdown. A successful run prints the retained ID (commit plus random suffix). It does not activate, restart, migrate your profile or establish compatibility.

After interruption check status for the ID before retrying. Private scratch may remain under /tmp or beside releases. A first install has no selection until deployment or manual restore.

## Contract for staging and health checks

Under `~/.local/opt/rig`, reserve `rig.png` for the menu and `active` for a single LF-terminated JSON record of active, previous, profile, pending and operation. Manual selections use one ASCII release ID followed by LF. Use 1 to 128 characters, starting with an ASCII letter or digit and continuing with letters, digits, dots, underscores or hyphens. The [launcher](../deploy/rig-deploy) checks required paths and executable permissions. Each immutable `releases/ID/` contains the following real files and complete directories.

```text
node_modules/electron/dist/    entire distribution including executable electron
desktop/                       main.cjs core.cjs preload.cjs profile.cjs rig.png
desktop/sidebar/               owned Herdr App runtime files
target/desktop/                index.html and built renderer assets
target/debug/                  executable rig and rig-pages
```

Stage publishes the complete tree without links by atomic rename to a fresh ID. Automatic deployment adds a schema marker before publication. Restore selects an ID separately. Atomic replacement covers process interruption on a local filesystem. Power loss durability is outside this contract. Keep every published directory unchanged, including failed versions. Workers and Herdr restore commands may retain absolute paths indefinitely. Retention alone does not guarantee a newer core can focus an older terminal whose recorded helper command differs. Each new invocation reads one selection and executes absolute paths within that tree. Desktop owns profile resolution and sibling lookup.

Build the real storage executable with `cargo build --frozen -p rig-pages`. Run `python3 deploy/test_launcher.py` and `python3 -B deploy/test_activation.py` for disposable home scenarios. With desktop-file-utils installed this also validates the menu file.

## Linux desktop control

The profile lock holder listens at `PROFILE/.control/desktop.sock` (Unix stream). Use stable trusted local paths and the same trusted user. Check that .control is a real directory owned by that user with mode 0700. For long paths connect relative to that directory. Verify SO_PEERCRED uid and pid before sending. A stale socket or unavailable control tells you nothing about whether the profile is in use.

Send one UTF-8 JSON object (maximum 65536 bytes), then `shutdown(SHUT_WR)`. Read one JSON object through EOF. Use a fresh connection and random 32 lowercase hex digit nonce each time. Bound the entire operation. Main allows two seconds for input, storage probe and renderer response, then up to fifteen seconds for a drain reply.

```json
{"op":"probe","profile":"/home/me/data/rig","release":"/home/me/.local/opt/rig/releases/r1","nonce":"8d400b149a8a432aa01889513768270d"}
```

Require all request fields echoed exactly, plus numeric `pid` matching the peer, per-launch UUID `instance` and `status`. Use physical absolute paths. Release is the parent of desktop fixed at startup. For activation require the newly launched process and immutable staged tree. A development checkout reports its own directory. Only `healthy` confirms this probe read pages and conversation summaries through the current editor storage process and a fresh renderer task saw the loaded view. A busy read slot can give `unavailable`. Retry probes with fresh nonces within the startup deadline. Probes never restart missing storage. A foreground operation can recover it. Read success makes no prediction about future saves.

To close, send `op` equal to `close` with the same paths, fresh nonce and the observed `instance`. Pin the process with pidfd before submitting and verify the peer again. Require both `drained` (save, layout and child shutdown complete) and observed exit. A `veto` leaves the window open for recovery. Stop on `unavailable`, invalid or missing reply, mismatch or timeout. A submitted close may finish after disconnection. Never force exit or infer success. Recheck selection under serialization before acting on a result.

After `mise run desktop-build`, run `node --test desktop/control.test.mjs` for disposable Electron checks using the [Python client fixture](../desktop/control.py).

## Running from the checkout

**After a failed save under `mise run desktop`, use Retry and close the window normally.** A second Ctrl+C can force the task to exit and lose fresh edits. To keep using Ctrl+C after a veto, build first and start Electron directly with the same profile selection.

```sh
mise run desktop-build && node_modules/electron/dist/electron desktop/main.cjs
```
