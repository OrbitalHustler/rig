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

The daemon starts without `RIG_PROFILE_DIR` and the executable path contains a space. On the first request for each of the three threads the simulated model checks for the existing developer directive and all six Rig operations. It takes the `whoami` command from the instructions and runs it through Codex. Look for three distinct `Verified whoami` lines. The coordinator uses its returned executable, profile, page and UUID. The runner checks refusal outside the conversation folder, with absent, conflicting or unknown IDs and after work stops. Hiding the page leaves a verified worker with the same identity and no live links.

1. Playwright starts Codex #1 on **Frame budget**. The runner sends the opening request through the [CLI](CLI.md). The scripted coordinator uses real Codex `exec_command` calls to create **Draw calls** (#2) and **Texture memory** (#3) with trailing `--name`. Its `conversation list` result must map each name to the Rig UUID returned by creation.
2. The coordinator sends independent tasks and checks both workers with `conversation status` while their replies are held. Both must report `active`. It reads both answers (420 draw calls and 64 MiB) and asks **Draw calls** to count again after batching.
3. The coordinator calls [conversation wait](WAKE.md) for the worker with a 30-second deadline. Core saves the wait and the coordinator ends its turn.
4. The notice includes the conversation, ending and last words. The coordinator checks the reply in history. The test verifies one wake.

| Screenshot | Codex #1 | Draw calls | Texture memory |
| --- | --- | --- | --- |
| `coordinator.png` | Newly created | | |
| `working.png` | Working | Working | Working |
| `follow-up.png` | Asleep | Working | Finished |
| `completed.png` | Finished | Finished | Finished |

At all three checkpoints with workers present, the test checks visible names and activity, verifies that each launcher is enabled and clicks each row’s **Check**. This demo does not launch Herdr or test live model decisions.

## Link an external coordinator

The same launcher then runs the [link scenario](../tests/workflow/link.mjs). A second native client forks a paginated thread, reverts a draft with `thread/revert` and holds a new turn outside Rig’s managed folders. The picker must offer the fork once. A file with the fork ID only in the rollout suffix cannot authorize linking. A private proxy limits listing to two rows per request and injects list and identity failures. Inspect `link.png` and `link-narrow.png` for duplicate names and keyboard selection. The test compares native state and checks that Rig only listed and read metadata while linking. Inspect `linked.png` for the enabled row. Open must reject a missing folder and missing history without fetching turns. With both present it should reach the unavailable Herdr installation in this namespace. The [native restart check](../desktop/restore.py) separately exercises a real terminal. The linked conversation identifies itself with an explicit profile and receives a message. A history revision change invalidates a read. A fresh read must exclude the discarded draft.

## Recover after daemon loss

The [recovery scenario](../tests/workflow/recovery.mjs) stops the disposable managed daemon and restores its dangling symlink. It saves a thread in a standalone TUI and reopens it with `--no-daemon resume`. This namespace has no systemd user manager. Check that Browse explains how to recover, then retry with a separately started daemon. Two reads must use the same listener. The fixture restarts the listener before Link, Preview and Start. Check alone must leave a killed daemon down. Inspect `recovered.png`. Rig shows Idle for the linked thread while the CLI reports `notLoaded` and the standalone TUI answers another simulated turn.

For a real cold start from Rig, build the debug binaries and run `./experiments/codex/run lifetime`. The [probe](../experiments/codex/lifetime.py) uses the user manager with a disposable home and loopback model. It checks concurrent starts, Core quit and crash during turns, and a tool finishing during service stop.
