# Run the two-worker Codex demo offline

Use Linux with unprivileged user namespaces, bubblewrap, Python 3, system Node (tested on 26.15), the repository Rust toolchain with cached crates and the standalone Codex package at `~/.local/bin/codex` (tested on 0.177.3). Have the locked npm dependencies and Electron 45.8.2 binary installed in this checkout. From the repository root with the default Cargo target directory, run

```sh
cargo build --locked --offline
CARGO_NET_OFFLINE=true mise run desktop-build
python3 tests/workflow/run.py
```

The [launcher](../tests/workflow/run.py) gives each run a new home, profile, PID and network namespace. Only loopback is available. It mounts the runtime, package and build inputs read-only. The only writable host mount is a fresh screenshot directory under `artifacts/workflow-*` printed at startup. The namespace disappears on exit or the 90-second timeout. Rerun the last command for a fresh demo.

**Use the launcher only.** The [scenario](../tests/workflow/offline.mjs) allows unattended shell execution inside this boundary for fixed fixture commands. It starts a private managed daemon and a simulated Responses endpoint. Playwright controls headless Electron. No login, running desktop or existing daemon is needed.

## What to look for

1. On **Frame budget**, Playwright starts Codex #1 and sends the opening request through the [CLI](CLI.md). The scripted model returns real `exec_command` calls. Each subsequent step requires the matching successful tool output. There is no runner fallback for worker commands.
2. The coordinator creates #2 and #3, sends separate draw-call and texture tasks and checks both while their replies are held. After release it reads both answers (420 draw calls and 64 MiB) and asks #2 to count again after batching. Look for nine tool results in the terminal.
3. With #1 idle, the runner launches [rig wake](WAKE.md) separately and releases the follow-up (105 draw calls). The test checks the claim against the completed worker turn, the exact notice and coordinator acknowledgment, refusal of a duplicate watch and empty final queues. A successful run prints `PASS` with the correlated IDs.

Inspect `coordinator.png`, `working.png` and `completed.png`. The latter two can look identical with numbered rows. The test verifies all three enabled launchers and clicks each **Check** while the workers are busy and again after completion. The CLI supplies activity and history evidence. This demo does not launch Herdr or test live model decisions.
