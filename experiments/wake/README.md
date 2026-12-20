# Wake one coordinator for one Codex request

Use a bounded check of [Rig CLI history](../../docs/CLI.md) while the caller is running. Check immediately, including on reconnect. A passive status change can prompt another check. There is no need to resume the worker or keep the creator connected for the decision. A stopped caller needs an explicit later check. This experiment provides no background service.

1. Before delegating, save the profile, distinct worker and coordinator links and a fresh worker client UUID. Give the wake its own fresh client UUID. Keep both keys even if a receipt disappears.
2. Run `conversation read` on the worker. Require one turn containing the exact user client ID and only one user input. Require `completed` for this trigger. Ignore unrelated turns. Surface ambiguous, failed or interrupted work separately. Missing evidence at the check limit is unresolved. A completed turn can have `answered: false` with this unphased simulator.
3. Claim the dependency once before sending. Include the worker, request and matched turn IDs in a short notice. Leave worker output in history. Use `conversation send` to the loaded coordinator, including while active. The coordinator can inspect the specific turn. Its own reply cannot satisfy the worker check.
4. After a lost receipt, inspect coordinator `status` and `read` by wake client ID. Never automatically resend either message. The queue and history are separate snapshots. Absence proves little and [reusing a key can execute twice](../messaging/README.md).

## Reproduce offline

On Linux with bubblewrap and user namespaces, Python 3, system Node with SQLite, cached Rust dependencies and the standalone Codex package behind `~/.local/bin/codex`, run from the repository root.

```sh
cargo build --locked --offline
python3 experiments/wake/run.py
```

[The launcher](run.py) runs two fresh private PID and network namespaces with temporary homes, a managed daemon and the [loopback model](../messaging/fixture.mjs). [The probe](probe.mjs) seeds just the schema 6 columns needed for two bound links. It uses the Rust CLI in fresh processes except for the lost wake receipt, where the [messaging sender](../messaging/rig.mjs) exits 75 before returning the add result. Fixture waits have a 12 second bound and the launcher caps each run at 90 seconds.

Observed with CLI, managed package and server 0.177.3 and Node 26.15.0.

| Check | Evidence |
| --- | --- |
| Passive client initialized and read worker history | Saw status and read-state changes. Only the creator saw the control turn's completion event. No wake for that other request. |
| Observer closed before delegation | Immediate bounded CLI checks found the requested completion. In the second run the first wake check came after reconnect and another completed worker turn. No completion replay appeared by the reconnect read. History recovered the earlier ID. |
| Busy coordinator | The held model request stayed active with exactly one pending wake key. Releasing the gate completed the held turn first, then the wake. |
| Lost receipt and repeated checks | Pending key visible even with empty sender stdout. Checks while queued and after coordinator completion left one attempt, one wake turn and an empty final queue. |

Both runs assert the same model order and print the correlated IDs and these summaries.

```text
PASS queued attempts 1 [ 'RIGother', 'RIGhold', 'RIGtask', 'RIGlater', 'RIGwake' ]
PASS uncertain attempts 1 [ 'RIGother', 'RIGhold', 'RIGtask', 'RIGlater', 'RIGwake' ]
```

## Limits

The exclusive claim file lives only in the fixture. A lasting owner would need to commit the dependency and claim across restarts. A crash between claim and send can lose the wake. This favors at most one attempt over guaranteed delivery. Client IDs assume cooperative senders. Duplicate and mixed-input rejection use synthetic projections. The CLI reads full history under its 4 MiB limit. An unavailable or cold coordinator needs attention. No daemon restart, desktop, live account, scheduler or production persistence was tested here.
