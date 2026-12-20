# Local deployment and recovery

For the Linux personal beta, use a trusted, case-sensitive local filesystem and Python 3.10+ at /usr/bin/python3. This bootstrap ships no release.

Run `./deploy/install.py` once from the source tree as the intended user. It installs under `~/.local` and writes `applications/dev.rig.Rig.desktop` under XDG_DATA_HOME (default `~/.local/share`). The KDE entry uses an absolute command and a copied icon. Use absolute paths or an existing PATH containing `~/.local/bin`. No shell or desktop settings change. Use ordinary absolute home paths, including spaces. The installer rejects characters that would need special menu escaping.

| Command under ~/.local/bin | Purpose |
| --- | --- |
| `Rig` | Open desktop, also used by KDE |
| `rig` | CLI, retaining the caller's working directory |
| `rig-pages` | Stable helper path for future Herdr sidebar queries |
| `rig-deploy` | Independent launcher and recovery program, also the target of the three relative links above |

Use one installer at a time with stable, trusted parent directories. Retry the same installer after interruption. It accepts identical files and refuses conflicts. Changes to the bootstrap itself require separate deliberate maintenance. Never reinstall it during a release switch.

## Deploy local main

From inside the trusted repository run `~/.local/bin/rig-deploy` without arguments. Use a desktop with the Linux control protocol and storage health support. Earlier builds can still be staged separately. Use Linux with pidfd support and Python with SQLite 3.37 or newer. Allow space for retained builds and database backups.

Choose one stable profile per installation. Export `RIG_PROFILE_DIR` with the physical absolute path for an existing profile, including a legacy checkout profile. Otherwise the dispatcher uses `rig` under absolute XDG_DATA_HOME or the default `~/.local/share`. Avoid symlinks and parent traversal. Use the same environment for the KDE launcher and every switch. Managed desktop launches refuse a different profile. CLI arguments and working directories remain independent.

The dispatcher holds a nonblocking writer lock from staging through confirmation. Retry a busy writer later. Keep paths stable and avoid launching another desktop or changing the profile during a switch. You can continue editing during the build.

1. Build and preflight the committed local main as described below. Automatic deployment also requires the disposable desktop to answer a fresh control probe and create a schema 6 database.
2. Check the target and profile. Only an empty new profile or a compatible schema 6 database is supported. The dispatcher compares the ordered columns, defaults, primary and unique keys of the three strict core tables with the supported layout. Unrelated tables are left alone. This check does not evaluate arbitrary constraints or triggers. A running desktop must confirm readiness and then drain edits and layout, stop storage and exit. A veto, unverifiable lock holder or lost acknowledgment stops the switch. Check the window before retrying.
3. After close, make and check a private SQLite backup under `~/.local/opt/rig/backup-*.sqlite`. Keep the printed path. The backup includes committed WAL data at snapshot time. It excludes external files and later writes. A backup failure can leave the old window closed. Only a reported successful backup should be used for recovery.
4. Record pending and launch the exact tree directly. Within 15 seconds require the launched PID and same-user socket peer, canonical release and profile, fresh nonce, instance and healthy loaded view. Only then rotate active and previous. This records a successful startup, with no prediction about future saves. CLI selection stays on the last confirmed version while pending.

## Check or recover

Run `~/.local/bin/rig-deploy status` after interruption or a lost reply. It shows retained, active, previous and pending IDs even when binaries are missing. It exits nonzero for missing or damaged selection, missing required active files or pending work. It does not probe or launch. Previous is a build ID and can represent the same commit.

Run `~/.local/bin/rig-deploy rollback` to start the previous confirmed release with the same drain, compatibility, backup and confirmation checks. This works outside the repository even if the active executable disappeared. Successful rollback swaps the two IDs. Check status before repeating. No switch restores a database, deletes a release or stops a daemon or watcher.

- A definite startup failure can start the original confirmed compatible release once. If that build fails validation before launch, an intact previous build can serve instead. Even successful recovery reports the requested switch as failed. A failed recovery stays pending. No automatic retry loop runs.
- On a timeout or interruption the candidate may still be running. Pending blocks ordinary desktop launches and new deployments. Check for a window, preserve drafts and close normally. Confirm all candidate processes have exited before requesting rollback. Never force exit or assume an unresponsive socket proves exit. A leftover lock requires manual investigation.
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
target/desktop/                index.html and built renderer assets
target/debug/                  executable rig and rig-pages
```

Stage publishes the complete tree without links by atomic rename to a fresh ID. Automatic deployment adds a schema marker before publication. Restore selects an ID separately. Atomic replacement covers process interruption on a local filesystem. Power loss durability is outside this contract. Keep every published directory unchanged, including failed versions. Workers and Herdr restore commands may retain absolute paths indefinitely. Retention alone does not guarantee a newer core can focus an older terminal whose recorded helper command differs. Each new invocation reads one selection and executes absolute paths within that tree. Desktop owns profile resolution and sibling lookup.

Build the real storage executable with `cargo build --frozen -p rig-pages`. Run `python3 deploy/test_launcher.py` and `python3 -B deploy/test_activation.py` for disposable home scenarios. With desktop-file-utils installed this also validates the menu file.
