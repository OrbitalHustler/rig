# Local deployment and recovery

For the Linux personal beta, use a trusted, case-sensitive local filesystem and Python 3.10+ at /usr/bin/python3. This bootstrap ships no release.

Run `./deploy/install.py` once from the source tree as the intended user. It installs under `~/.local` and writes `applications/dev.rig.Rig.desktop` under XDG_DATA_HOME (default `~/.local/share`). The KDE entry uses an absolute command and a copied icon. Use absolute paths or an existing PATH containing `~/.local/bin`. No shell or desktop settings change. Use ordinary absolute home paths, including spaces. The installer rejects characters that would need special menu escaping.

| Command under ~/.local/bin | Purpose |
| --- | --- |
| `Rig` | Open desktop, also used by KDE |
| `rig` | CLI, retaining the caller's working directory. The dispatcher routes `rig --sidebar` to the selected release’s `rig-core --sidebar` for Herdr App |
| `rig-deploy` | Independent launcher and recovery program, also the target of the two relative links above |

Use one installer at a time with stable, trusted parent directories. Retry the same installer after interruption. It accepts identical files and refuses conflicts. Changes to the bootstrap itself require separate deliberate maintenance. Never reinstall it during a release switch.

Update the stable dispatcher once to use the two-binary release layout and sidebar command. Stage and rollback leave the installed dispatcher unchanged. With deployment and sidebar development idle, review the difference between the installed regular file and the trusted checkout’s `deploy/rig-deploy`. Keep a backup and stop if you find unexpected local changes. From the checkout root, replace only the dispatcher atomically on the same filesystem.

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

Open **Rig** from the menu or run `~/.local/bin/Rig`. Do this once after login or reboot. The installed launcher waits for the desktop to open the profile and checks the verified Core owner. If no owner answers, a detached supervisor starts the selected Core. Core waits up to two seconds for offline operations to release shared directory locks. An exclusive holder still prevents admission. If the window closes before the first successful health probe, an ordinary launch still checks the initialized database after a zero exit and can start Core. This cannot confirm the last edit. Concurrent launches share one owner. The editor keeps its own storage process.

Close every window and [waits](WAKE.md) and enabled automatic journals continue. Reviews can use Codex even with the desktop closed. Reopening Rig checks the owner again. There is no login autostart, service installation or crash restart loop. This assumes the login environment allows detached descendants to keep running. Logout cleanup depends on the session manager. The checkout, CLI and sidebar never start Core as a side effect of opening a profile.

Check the actual owner with `~/.local/bin/rig core status --profile "$profile"` using the physical absolute directory. Success reports the verified PID, directory and database identity at that instant. A failure can mean startup, shutdown or an unverifiable owner. Do not remove locks or kill an unknown process. In an open Journal, **Core unavailable** leaves the saved setting intact. Keep editing, check diagnostics by running the installed Rig command in a terminal, correct the cause and open Rig again even with that window still open. The panel rediscovers the owner automatically. The command waits for a window it launches to exit and returns nonzero if startup was unconfirmed or Electron failed. A broken release layout, including missing executables, requires repair before launch.

The [foreground supervisor](WAKE.md#supervise-a-disposable-profile-on-linux) is for isolated trials. Avoid starting another supervisor or standalone Core during deployment.

## Iterate on the Herdr App sidebar

Run `rig-deploy dev herdr` from the checkout root or a worktree with a confirmed local release and an adopted sidebar. Edit [the mod](../desktop/sidebar/README.md) in that checkout. The watcher checks the saved files with `herdr-app check` and exchanges the complete directory on success. A rejected edit keeps the last working copy. Save a correction to retry. Herdr App reloads it in the running window. Check `herdr-app status` for runtime errors and inspect the result. A visible sidebar alone can be an older version.

Press Ctrl+C before a deployment or rollback. The watcher holds the release lock and leaves the last preview installed when stopped. Run `rig-deploy` to publish local main again. It packages the sidebar from the same commit as the desktop. A normal rollback publishes the previous release’s sidebar. A failed candidate startup leaves the existing mod alone. Stage and emergency restore do not publish a mod.

The optional target is `~/.config/herdr-app/mods/rig-side`. First back up the whole personal clone outside the mods directory. Check for personal edits and move any customizations you want into the repository. Adoption requires the nine runtime files, `source.js` and an empty regular `.rig-managed` file. The two editor support files generated by Herdr are optional. Only opt in when Rig may replace the entire directory. The dispatcher generates `source.js` pointing at the installed `~/.local/bin/rig`. Keep layouts and other settings separate. With no clone the desktop can deploy independently.

## Deploy local main

From inside the trusted repository run `~/.local/bin/rig-deploy` without arguments. Use a desktop with the Linux control protocol and storage health support. Earlier builds can still be staged separately. Use Linux with pidfd support and Python with SQLite 3.37 or newer. Allow space for retained builds and database backups.

Choose one stable profile per installation. Export `RIG_PROFILE_DIR` with the physical absolute path for an existing profile. Otherwise the dispatcher uses `rig` under absolute XDG_DATA_HOME or the default `~/.local/share`. Rig rejects symlinks and parent traversal. Checkout files do not influence the default. Use the same environment for the KDE launcher and every switch. Managed desktop launches refuse a different profile. CLI arguments and working directories remain independent.

New profiles need no marker. For a marked profile, desktop startup and sidebar discovery require the original directory and an existing regular pages.sqlite file. The private .rig-profile.json must contain only version 1, a lowercase UUIDv4 id and the directory inode as a decimal string. Keep the marker intact.

Keep the profile directory and database in place. Before any manual move or restore, stop the desktop, Core, foreground watches and journal helpers. Closing the window alone can leave background work running. The beta does not support profile relocation or swapping a database underneath saved work, even across restarts.

If a crash interrupts a write, open Rig normally. When SQLite needs to roll back a managed profile, Rig takes the startup and profile locks and checks a private copy of the database and journal before allowing recovery of the originals. Allow temporary space for that pair in the installation directory. If startup fails, keep both files together and check the error before retrying. Never delete the journal to force an open.

The dispatcher holds a nonblocking writer lock from staging through confirmation. Retry a busy writer later. Keep paths stable and avoid launching another desktop or changing the profile during a switch. You can continue editing notes during the build. Before switching, save any unsent chat draft elsewhere and record the client ID of any uncertain send. Those live only in the current window. Check the queue and history before repeating a message.

1. Build and preflight the committed local main as described below. Automatic deployment also requires the disposable desktop to answer a fresh control probe and create a schema 6 database.
2. Check the target and profile. Only an empty new profile or a compatible schema 6 database is supported. The dispatcher compares the ordered columns, defaults, primary and unique keys of the three strict core tables with the supported layout. Unrelated tables are left alone. This check does not evaluate arbitrary constraints or triggers. A running desktop must confirm readiness and then drain edits and layout, stop storage and exit. A veto, unverifiable lock holder or lost acknowledgment stops the switch. Check the window before retrying.
3. After close, verify any running Core against the physical profile and installed executable, request graceful shutdown and wait up to 165 seconds for exit. An unknown owner or incomplete drain stops the switch. Reopen Rig to resume work on a settled release after an interruption. Then make and check a private SQLite backup under `~/.local/opt/rig/backup-*.sqlite`. Keep the printed path. The backup includes committed WAL data at snapshot time. It excludes external files and later writes. A backup failure can leave the old window closed. Only a reported successful backup should be used for recovery.
4. Record pending and launch the exact tree directly. Within 15 seconds require the launched PID and same-user socket peer, canonical release and profile, fresh nonce, instance and healthy loaded view. Publish the validated sidebar when adopted, then rotate active and previous. This records a successful startup, with no prediction about future saves. CLI selection stays on the last confirmed version while pending.
5. Start and verify Core from the confirmed release. This also applies to rollback and automatic recovery. If Core startup fails, the command reports failure and keeps the confirmed desktop open. Check Core status separately and reopen Rig to retry. The launcher never closes an editor to recover from Core failure.

## Check or recover

Run `~/.local/bin/rig-deploy status` after interruption or a lost reply. It shows retained, active, previous and pending IDs even when binaries are missing. It exits nonzero for missing or damaged selection, missing required active files or pending work. It does not probe or launch. Previous is a build ID and can represent the same commit.

Run `~/.local/bin/rig-deploy rollback` to start the previous confirmed release with the same drain, compatibility, backup and confirmation checks. This works outside the repository even if the active executable disappeared. Successful rollback swaps the two IDs. Check status before repeating. No switch restores a database, deletes a release or stops a provider daemon. Background work can pause during Core replacement.

- A definite startup failure can start the original confirmed compatible release once. If that build fails validation before launch, an intact previous build can serve instead. Even successful recovery reports the requested switch as failed. A failed recovery stays pending. No automatic retry loop runs.
- On a timeout or interruption the candidate may still be running. Pending blocks ordinary desktop launches and new deployments. Check for a window, preserve drafts and close normally. Confirm all candidate processes have exited before requesting rollback. Never force exit or assume an unresponsive socket proves exit. If a lock remains but no window appears, check for a surviving Electron process using that profile and confirm the lock owner before attempting recovery. Do not delete the lock to force a switch.
- With pending work, rollback retries an interrupted explicit rollback toward its target, or returns to the original confirmed active after an upgrade. If that build fails validation or recovery itself is pending, rollback prefers the previous build when available. Without a confirmed release it retries the pending first install. Check status and the printed errors if the target or backup failed. Resolve any schema or lock problem before proceeding.
- As a last resort after verifying all windows are closed and database compatibility independently, use `~/.local/bin/rig-deploy restore ID`. This layout-only manual override clears pending, managed profile and verified history. It never invokes the product or switches a running Core. For an installed session, stop the detached supervisor before this override. The [disposable foreground exercise](WAKE.md#supervise-a-disposable-profile-on-linux) uses an explicit reload instead. Check status before opening Rig manually. A manual selection cannot supply automatic fallback.

## Stage committed local main

From inside the trusted Rig repository run `~/.local/bin/rig-deploy stage`. Use the installed dispatcher with stage support. Running the source file directly would derive a different installation root. Staging never updates the bootstrap.

Use Linux x86-64 with glibc 2.28+, procfs, executable /tmp, Git, the pinned Rust toolchain, Node 26, npm, unzip and Electron system libraries. Use trusted absolute PATH entries and warm caches for Cargo, npm (`npm config get cache`) and Electron (one matching zip under `$XDG_CACHE_HOME/electron/*/`, defaulting to `~/.cache/electron`). The frozen Cargo build, offline npm ci and checksum-verified Electron extraction fail on missing inputs. Committed code and build tools run as you. Use only trusted sources.

Stage prints the full local main commit, builds its regular files privately and runs the assembled desktop twice headlessly. It creates a note in a temporary profile, checks exact text after reopening and requires clean shutdown. A successful run prints the retained ID (commit plus random suffix). It does not activate, restart, migrate your profile or establish compatibility.

After interruption check status for the ID before retrying. Private scratch may remain under /tmp or beside releases. A first install has no selection until deployment or manual restore.

## Contract for staging and health checks

Under `~/.local/opt/rig`, reserve `rig.png` for the menu and `active` for a single LF-terminated JSON record of active, previous, profile, pending and operation. Manual selections use one ASCII release ID followed by LF. Use 1 to 128 characters, starting with an ASCII letter or digit and continuing with letters, digits, dots, underscores or hyphens. The [launcher](../deploy/rig-deploy) checks required paths and executable permissions. Each immutable `releases/ID/` contains the following real files and complete directories.

```text
node_modules/electron/dist/    entire distribution including executable electron
desktop/                       runtime .cjs modules and rig.png
desktop/sidebar/               owned Herdr App runtime files
target/desktop/                index.html and built renderer assets
target/debug/                  executables rig and rig-core
```

Keep runtime CommonJS files directly under `desktop/`. Use lowercase letters and digits in hyphen-separated words, starting with a letter, followed by `.cjs`. Stage copies every such module from the snapshot, including lazy dependencies like `journal.cjs` and `journal-keeper.cjs`. Reserve the words `test`, `tests`, `spec`, `specs`, `fixture`, `fixtures` and `config` for excluded files. Name non-runtime files accordingly, use dotted suffixes like `.test.cjs` or `.config.cjs`, or keep them elsewhere. Stage does not trace imports or discover nested modules. Launch and rollback still require only `main.cjs`, `core.cjs`, `preload.cjs` and `profile.cjs` among these modules.

Stage publishes the complete tree without links by atomic rename to a fresh ID. Automatic deployment adds a schema marker before publication. Restore selects an ID separately. Atomic replacement covers process interruption on a local filesystem. Power loss durability is outside this contract. Keep every published directory unchanged, including failed versions. Workers and Herdr restore commands may retain absolute paths indefinitely. Retention alone does not guarantee a newer core can focus an older terminal whose recorded helper command differs. Each new invocation reads one selection and executes absolute paths within that tree. The dispatcher resolves the profile and passes its physical path to Electron and the supervisor. Electron validates it and resolves its own siblings.

After `mise run desktop-build`, run `python3 -B deploy/test_launcher.py`, `python3 -B deploy/test_activation.py` and `node --test deploy/session.test.mjs`. These use disposable homes. With desktop-file-utils installed the first also validates the menu file. The last opens real headless Electron, interrupts Core and checks the journal and saved note without a provider.

## Linux desktop control

The profile lock holder listens at `PROFILE/.control/desktop.sock` (Unix stream). Use stable trusted local paths and the same trusted user. Check that .control is a real directory owned by that user with mode 0700. For long paths connect relative to that directory. Verify SO_PEERCRED uid and pid before sending. A stale socket or unavailable control tells you nothing about whether the profile is in use.

Send one UTF-8 JSON object (maximum 65536 bytes), then `shutdown(SHUT_WR)`. Read one JSON object through EOF. Use a fresh connection and random 32 lowercase hex digit nonce each time. Bound the entire operation. Main allows two seconds for input, storage probe and renderer response, then up to fifteen seconds for a drain reply.

```json
{"op":"probe","profile":"/home/me/data/rig","release":"/home/me/.local/opt/rig/releases/r1","nonce":"8d400b149a8a432aa01889513768270d"}
```

Require all request fields echoed exactly, plus numeric `pid` matching the peer, per-launch UUID `instance` and `status`. Use physical absolute paths. Release is the parent of desktop fixed at startup. For activation require the newly launched process and immutable staged tree. A development checkout reports its own directory. Only `healthy` confirms this probe read pages and conversation summaries through the current editor storage process and a fresh renderer task saw the loaded view. A busy read slot can give `unavailable`. An empty probe reply can mean the two seconds elapsed. Retry probes with fresh nonces against the same peer within the startup deadline. Probes never restart missing storage. A foreground operation can recover it. Read success makes no prediction about future saves.

To close, send `op` equal to `close` with the same paths, fresh nonce and the observed `instance`. Pin the process with pidfd before submitting and verify the peer again. Require both `drained` (save, layout and child shutdown complete) and observed exit. A `veto` leaves the window open for recovery. Stop on `unavailable`, invalid or missing reply, mismatch or timeout. A submitted close may finish after disconnection. Never force exit or infer success. Recheck selection under serialization before acting on a result.

After `mise run desktop-build`, run `node --test desktop/control.test.mjs` for disposable Electron checks using the [Python client fixture](../desktop/control.py).

## Running from the checkout

**After a failed save under `mise run desktop`, use Retry and close the window normally.** A second Ctrl+C can force the task to exit and lose fresh edits. To keep using Ctrl+C after a veto, build first and start Electron directly with the same profile selection.

```sh
mise run desktop-build && node_modules/electron/dist/electron desktop/main.cjs
```
