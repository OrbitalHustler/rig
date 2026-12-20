# Sending to a linked Codex thread

**First slice.** Give a local CLI three commands for an existing Rig conversation UUID. Read the committed link from an explicit profile, close SQLite, verify the original thread through the existing shared daemon, then send one text input or return JSON. Limit sending to loaded threads. Leave cold threads alone and report their status. No second Electron instance, new service, terminal input or native resume needed for this slice.

## Reproduce

From the repository root run `python3 experiments/messaging/run.py`. Look for `PASS` and the ordered fake requests. Each run destroys its own fixture. Tested on Linux with Codex CLI, managed package and app server **0.177.3**, system Node 26.15.0, Python 3, bubblewrap with user namespaces and tmux. The launcher expects the standalone package behind `~/.local/bin/codex`. It mounts the package read-only, clears inherited environment, unshares the network and PID namespace, uses tmpfs for home and temp, and has no display. The fake Responses server and Node WebSocket-to-Unix relay use only private loopback. Rust can already open the Unix WebSocket directly.

[Scenario](codex.mjs) starts and names a persisted thread, closes its creator, and runs [the CLI probe](rig.mjs) in a fresh process per command. Inside the fixture the shapes are `rig.mjs send RIG_UUID CLIENT_UUID` with text on stdin, `rig.mjs status RIG_UUID` and `rig.mjs read RIG_UUID`. The harness supplies IDs and prints receipts. The extra drop mode exits inside the client before returning the add result. Only the fixture deliberately replays a send.

| Check | Observed |
| --- | --- |
| Idle, no terminal | A separate sender queued by full ID and exited. A new reader matched the client ID to the completed turn and fake answer on that thread. |
| Attached and busy | Native `codex --remote unix:// resume` displayed history. CLI queue started a held turn. Both daemon adds and another CLI queue waited behind it. The held answer completed first, subsequent requests ran in order and the unsent draft remained visible. No steering or interrupt requested. |
| Terminal closed | After killing private tmux, another process sent to the loaded thread and got a completed turn on the same UUID. |
| Killed daemon, restarted | History retained client IDs. Both queue routes accepted cold input while status stayed `notLoaded`. Explicit `thread/resume` drained CLI input. A daemon add survived another kill and drained before the new CLI `--resume` message. Resume can run older queued work. |
| Lost receipt | Sender exited 75 with empty stdout. Another process saw the key queued and absent from turns. Reusing that key while pending and again after completion yielded **three completed turns**. |
| Desktop contention | A simulated schema-6 writer held an uncommitted title update during status and send. The read-only lookup worked. An exclusive lock and a committed deleted page each blocked dispatch. |

## Choosing the route

`codex queue --remote unix:// --thread UUID --message TEXT` is the smallest external send. It prints a queue ID and thread ID. Text goes in argv and the CLI generates the client ID. Its help warns that a failed optional resume can still exit successfully. Don't infer delivery from exit zero.

Prefer the [existing Rust connection](../../desktop/src/conversations/codex.rs) for the three commands. Standard initialization allowed history reads but queue add returned `-32600` without `capabilities.experimentalApi=true`. Enable that capability on the messaging connection and fail closed on unsupported versions. Use `thread/read` for identity and status, `thread/queue/list` for pending submissions, and `thread/queue/add` with one text input and a caller-generated `clientUserMessageId`. Reading snapshots worked without subscribing or resuming. The resumed connection also received turn start and completion events.

- **Accepted** means an add receipt or matching pending entry. Preserve its queue ID.
- **Delivered to the thread** means a matching `userMessage.clientId` in a turn from `thread/read` with `includeTurns`. The fake model independently saw the marker. Thread history alone cannot prove model receipt.
- **Answered** requires a completed matching turn with an assistant answer. Keep in-progress, interrupted, failed and empty outcomes distinct. The probe projects the last agent text for simple single-input turns only.
- **Uncertain** means the receipt was lost and evidence is insufficient. Retain the thread and client key before dispatch. Check queue and history by key, including pagination. These reads are separate snapshots. Absence is inconclusive. Never automatically resend or switch transports. A client key correlates attempts and cannot enforce once-only execution across concurrent callers.

[Electron](../../desktop/main.cjs) takes a single-instance lock and [the core](../../desktop/core.cjs) uses private stdio. For a separate CLI use a short read-only lookup like [sidebar](../../desktop/src/conversations/mod.rs), without its terminal-pin filter. Avoid [Pages::open](../../desktop/src/pages.rs), which can create or migrate. Require the intended schema, active page, bound Codex link, matching canonical home, cwd, root UUID and saved rollout. No profile writes or held database locks during provider I/O. A later page deletion or unload can race dispatch. Atomic coordination with desktop edits would require a shared owner.

## Limits

The desktop binary was absent. The writer used the relevant SQLite columns only. No Electron, Herdr, real account or live model ran. The probe reads one queue page and small histories. Before relying on this, test actual desktop contention, larger histories against Rig's 4 MiB bound, version drift, approvals and concurrent native sends offline. With explicit opt-in, verify the intended account and managed daemon version, a real reply and draft preservation in Herdr. This probe makes no promise about cold recovery or exactly-once delivery.
