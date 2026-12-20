# Local launcher and manual recovery

For the Linux personal beta, use a trusted, case-sensitive local filesystem and Python 3.10+ at /usr/bin/python3. This bootstrap ships no release.

Run `./deploy/install.py` once from the source tree as the intended user. It installs under `~/.local` and writes `applications/dev.rig.Rig.desktop` under XDG_DATA_HOME (default `~/.local/share`). The KDE entry uses an absolute command and a copied icon. Use absolute paths or an existing PATH containing `~/.local/bin`. No shell or desktop settings change. Use ordinary absolute home paths, including spaces. The installer rejects characters that would need special menu escaping.

| Command under ~/.local/bin | Purpose |
| --- | --- |
| `Rig` | Open desktop, also used by KDE |
| `rig` | CLI, retaining the caller's working directory |
| `rig-pages` | Stable helper path for future Herdr sidebar queries |
| `rig-deploy` | Independent launcher and recovery program, also the target of the three relative links above |

Use one installer at a time with stable, trusted parent directories. Retry the same installer after interruption. It accepts identical files and refuses conflicts. Changes to the bootstrap itself require separate deliberate maintenance. Never reinstall it during a release switch.

## Stage committed local main

From inside the trusted Rig repository run `~/.local/bin/rig-deploy stage`. Use the installed dispatcher with stage support. Running the source file directly would derive a different installation root. Staging never updates the bootstrap.

Use Linux x86-64 with glibc 2.28+, procfs, executable /tmp, Git, the pinned Rust toolchain, Node 26, npm, unzip and Electron system libraries. Use trusted absolute PATH entries and warm caches for Cargo, npm (`npm config get cache`) and Electron (one matching zip under `$XDG_CACHE_HOME/electron/*/`, defaulting to `~/.cache/electron`). The frozen Cargo build, offline npm ci and checksum-verified Electron extraction fail on missing inputs. Committed code and build tools run as you. Use only trusted sources.

Stage prints the full local main commit, builds its regular files privately and runs the assembled desktop twice headlessly. It creates a note in a temporary profile, checks exact text after reopening and requires clean shutdown. A successful run prints the retained ID (commit plus random suffix). It does not activate, restart, migrate your profile or establish compatibility.

Stage and restore share a nonblocking writer lock. Retry a busy command after the writer finishes. After interruption check status for the ID before retrying. Private scratch may remain under /tmp or beside releases. A first install has no selection, so status lists releases and exits nonzero until manual selection.

## When the selected version fails

Run `~/.local/bin/rig-deploy status`. It lists retained IDs, shows the selected ID when readable and exits nonzero for missing or invalid selection or required paths. Health remains unknown even when layout checks pass. A binary can still fail at startup.

Close the old desktop normally. Choose a previously working ID compatible with the current database. Run `~/.local/bin/rig-deploy restore ID` with that ID, then check status again, including after a lost acknowledgment. Launch Rig again. Restore never invokes the product, restarts processes or reverts data. A failed target check leaves the selection alone. An already running desktop can keep its profile lock.

## Contract for staging and health checks

Under `~/.local/opt/rig`, reserve `rig.png` for the menu and `active` for one ASCII release ID followed by LF. Use 1 to 128 characters, starting with an ASCII letter or digit and continuing with letters, digits, dots, underscores or hyphens. The [launcher](../deploy/rig-deploy) checks required paths and executable permissions. Each immutable `releases/ID/` contains the following real files and complete directories.

```text
node_modules/electron/dist/    entire distribution including executable electron
desktop/                       main.cjs core.cjs preload.cjs profile.cjs rig.png
target/desktop/                index.html and built renderer assets
target/debug/                  executable rig and rig-pages
```

Stage publishes the complete tree without links by atomic rename to a fresh ID. Restore selects an ID separately. Atomic replacement covers process interruption on a local filesystem. Power loss durability is outside this contract. Keep every published directory unchanged, including failed versions. Workers and Herdr restore commands may retain absolute paths indefinitely. Retention alone does not guarantee a newer core can focus an older terminal whose recorded helper command differs. Each new invocation reads one selection and executes absolute paths within that tree. Desktop owns profile resolution and sibling lookup.

For #27 verify the specific release independently before recording health. Coordinate automatic rollback with manual selection and verify database compatibility first.

Run `python3 deploy/test_launcher.py` for the disposable home scenarios. With desktop-file-utils installed this also validates the menu file.

## Linux desktop control

The profile lock holder listens at `PROFILE/.control/desktop.sock` (Unix stream). Use stable trusted local paths and the same trusted user. Check that .control is a real directory owned by that user with mode 0700. For long paths connect relative to that directory. Verify SO_PEERCRED uid and pid before sending. A stale socket or unavailable control tells you nothing about whether the profile is in use.

Send one UTF-8 JSON object (maximum 65536 bytes), then `shutdown(SHUT_WR)`. Read one JSON object through EOF. Use a fresh connection and random 32 lowercase hex digit nonce each time. Bound the entire operation. Main allows two seconds for input, storage probe and renderer response, then up to fifteen seconds for a drain reply.

```json
{"op":"probe","profile":"/home/me/data/rig","release":"/home/me/.local/opt/rig/releases/r1","nonce":"8d400b149a8a432aa01889513768270d"}
```

Require all request fields echoed exactly, plus numeric `pid` matching the peer, per-launch UUID `instance` and `status`. Use physical absolute paths. Release is the parent of desktop fixed at startup. For activation require the newly launched process and immutable staged tree. A development checkout reports its own directory. Only `healthy` confirms this probe read pages and conversation summaries through the current editor storage process and a fresh renderer task saw the loaded view. A busy read slot can give `unavailable`. Retry probes with fresh nonces within the startup deadline. Probes never restart missing storage. A foreground operation can recover it. Read success makes no prediction about future saves.

To close, send `op` equal to `close` with the same paths, fresh nonce and the observed `instance`. Pin the process with pidfd before submitting and verify the peer again. Require both `drained` (save, layout and child shutdown complete) and observed exit. A `veto` leaves the window open for recovery. Stop on `unavailable`, invalid or missing reply, mismatch or timeout. A submitted close may finish after disconnection. Never force exit or infer success. Recheck selection under serialization before acting on a result.

After `mise run desktop-build`, run `node --test desktop/control.test.mjs` for disposable Electron checks using the [Python client fixture](../desktop/control.py).
