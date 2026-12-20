# Run the two-worker Codex demo offline

Use Linux with unprivileged user namespaces, bubblewrap, Python 3, util-linux (script), procps, system Node (tested on 26.15), the repository Rust toolchain with cached crates and the standalone Codex package at `~/.local/bin/codex` (tested on 0.179.0). Have the locked npm dependencies and Electron 45.8.2 binary installed in this checkout. From the repository root with the default Cargo target directory, run

```sh
cargo build --locked --offline
CARGO_NET_OFFLINE=true mise run desktop-build
python3 tests/workflow/run.py
```

The [launcher](../tests/workflow/run.py) gives each run a new home, profile, PID and network namespace. Only loopback is available. It mounts the runtime, package and build inputs read-only. The only writable host mount is a fresh screenshot directory under `artifacts/workflow-*` printed at startup. The namespace disappears on exit or the 90-second timeout. Rerun the last command for a fresh demo.

**Use the launcher only.** The [scenario](../tests/workflow/offline.mjs) allows unattended shell execution inside this boundary for fixed fixture commands. It starts a private managed daemon and a simulated Responses endpoint. Playwright controls headless Electron. No login, running desktop or existing daemon is needed.

## What to look for

The daemon starts without `RIG_PROFILE_DIR` and the executable path contains a space. On the first request for each of the three threads the simulated model checks for the existing developer directive and all six Rig operations. It takes the `whoami` command from the instructions and runs it through Codex. Look for three distinct `Verified whoami` lines. The coordinator uses its returned executable, profile, page and UUID. The runner also checks refusal outside the node, with absent, conflicting or unknown IDs, on a hidden page and after work stops.

1. Playwright starts Codex #1 on **Frame budget**. The runner sends the opening request through the [CLI](CLI.md). The scripted coordinator uses real Codex `exec_command` calls to create **Draw calls** (#2) and **Texture memory** (#3) with trailing `--name`. Its `conversation list` result must map each name to the Rig UUID returned by creation.
2. The coordinator sends independent tasks and checks both workers with `conversation status` while their replies are held. Both must report `active`. It reads both answers (420 draw calls and 64 MiB) and asks **Draw calls** to count again after batching.
3. The coordinator starts [rig wake](WAKE.md) for that exact follow-up with a 30-second deadline. Codex returns a running command session. The coordinator ends its turn while the watcher continues. The runner verifies the mixed activity on the page before releasing the follow-up (105 draw calls).
4. The notice wakes the coordinator. It uses `write_stdin` with empty input to collect the same command’s exit status and delivery receipt. It reads the exact completed turn through the CLI, checks that both workers are idle and reports the drop from 420 to 105 draw calls. The runner checks the claim, completed turn, exact notice, single acknowledgment, duplicate refusal and empty queues. Look for `Watcher session` and a final `PASS` with the correlated IDs.

The watcher stays inside the private daemon’s command session. This requires Codex to preserve the session across turns. There is no permanent service or external watcher fallback. The runner invokes the same watch again only to verify that the existing claim prevents another notice.

| Screenshot | Codex #1 | Draw calls | Texture memory |
| --- | --- | --- | --- |
| `coordinator.png` | Newly created | | |
| `working.png` | Working | Working | Working |
| `follow-up.png` | Idle | Working | Idle |
| `completed.png` | Idle | Idle | Idle |

At all three checkpoints with workers present, the test checks visible names and activity, verifies that each launcher is enabled and clicks each row’s **Check**. This demo does not launch Herdr or test live model decisions.

## Link an external coordinator

The same launcher then runs the [link scenario](../tests/workflow/link.mjs). A second native client forks a paginated thread, reverts a draft with `thread/revert` and holds a new turn outside nodes. The picker must offer the fork once. A file with the fork ID only in the rollout suffix cannot authorize linking. A private proxy limits listing to two rows per request and injects list and identity failures. Inspect `link.png` and `link-narrow.png` for duplicate names and keyboard selection. The test compares native state and checks that Rig only listed and read metadata while linking. Inspect `linked.png` for the enabled row. Open must reject a missing folder and missing history without fetching turns. With both present it should reach the unavailable Herdr installation in this namespace. The [native restart check](../desktop/restore.py) separately exercises a real terminal. The coordinator runs explicit-profile discovery in the same turn, then receives a message and a wake for a completed task. The test checks that a read spanning two rollout paths fails and a fresh read shows the retained and new turns without the discarded draft. Look for `PASS linked coordinator` before the final workflow result.

## Recover after daemon loss

The [recovery scenario](../tests/workflow/recovery.mjs) stops the disposable managed daemon and restores its dangling symlink. It saves a thread in a standalone TUI, reopens it with `--no-daemon resume`, browses twice and checks the listener PID. It uses native stop between Browse and Link, kills the fixture listener before Preview and stops it again before Start. Inspect `recovered.png`. Rig shows the linked thread as Unloaded while the original TUI answers another simulated turn. The runner verifies configuration, package selection and native version and stop after desktop exit.

## Relocate one disposable Codex conversation

**Only in the isolated lab. Keep personal profiles in place.** With the prerequisites and builds above, run `python3 tests/workflow/run.py --relocate`. The [scenario](../tests/workflow/relocate.mjs) uses the installed shared daemon package, a private home, a loopback model and headless Electron. It never needs a login. Rerun for a clean disposable pair.

The operation under test is `rig conversation relocate RIG_UUID --from SOURCE --profile TARGET`. It changes a binding after an intact rename. It does no copying or moving. Both paths must have canonical absolute spelling, the source must be absent with its parent intact, and the target must contain the original closed profile. Use the original Rig UUID. Keep the same Codex home and exclusive control from shutdown through verification. Close all clients including standalone sessions. A shared daemon cannot detect every standalone client. A copied profile, concurrent writer or changing filesystem invalidates this procedure.

1. Before a lab move, close the desktop and clients, shut down the disposable service cleanly and keep a paired backup of the whole profile and its private Codex home at the same point in time. Record both paths, the Rig and native IDs and an earlier reply. Keep backups outside the moved tree. The automated fixture discards the entire pair on exit.
2. After the rename, start the isolated daemon cold. The command accepts one visible managed Codex link with the exact Rig name and fully answered history. Keep external imports in their existing folders. Remove no pins, pending rows or Git pointers to force acceptance. Even an idle loaded managed thread, queued input, a hidden link, Git metadata named `.git`, a symlink or a special file in the profile blocks this trial.
3. Exit 2 with `relocation: pending` means the binding still has the old path. Restart only the private fixture daemon cleanly and repeat the identical command. A cold original path permits a fresh attempt. A verified new path permits a single SQLite commit. Exit 0 reports `committed`. No relocation call sends a turn.
4. After interruption or missing output, keep clients closed. Check ordinary `conversation status` and `conversation read` at the target for a lost commit acknowledgement. If unconfirmed, restart the isolated daemon and repeat with the original arguments. A refusal can follow a provider effect. If identity or history still disagrees, stop and discard the fixture or restore both complete backups together at their original paths with all processes stopped. Never edit a rollout, delete intent or reuse the source to bypass checks.

On Linux with Codex 0.179.0, a cold read after restart retained the new directory and earlier reply without another turn. After commit, resume without a cwd override ran real `pwd` and `rig whoami` from the moved page. A second reply and the first survived another restart. Look for `PASS relocation` with the original IDs, home and new directory. This checks execution after commit because normal identity lookup requires the new binding. Herdr, real accounts, other versions, restoration of backups and concurrent clients remain unverified.
