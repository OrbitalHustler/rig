# Wake a Codex coordinator once

Use two distinct loaded Codex conversations from [conversation list](CLI.md). Both the task and notification can start real work with the receiving thread's permissions. Build with `cargo build --locked` on Linux.

In an independent shell, set the two Rig UUIDs and the profile. Save the task ID before delegating once.

```sh
rig=./target/debug/rig
profile="/absolute/path/to/your/open/profile"
worker='paste-worker-rig-uuid'
coordinator='paste-coordinator-rig-uuid'
task=$(cat /proc/sys/kernel/random/uuid)
printf 'Task %s\n' "$task"
printf '%s' 'Review the migration and report any blockers.' |
  "$rig" conversation send "$worker" --profile "$profile" --client-id "$task"
```

Run the observer with that exact ID. If the coordinator already delegated, skip the send and use its saved ID. A missing receipt is never a reason to resend.

```sh
"$rig" wake "$worker" --client-id "$task" --coordinator "$coordinator" \
  --profile "$profile" --timeout 1200
```

Keep this foreground process running outside the coordinator turn so the coordinator can go idle. A busy coordinator queues the notice behind existing work. Rig starts no service and never resumes a thread. Stopping the watcher leaves the worker alone. A send already in flight may still finish.

## What counts

The [watcher](../src/wake.rs) uses the same executable's conversation commands. It checks history immediately and polls with one second between checks. The observation deadline is 1 to 86400 seconds. An in-flight CLI operation can finish later under its own budget. History and queue limits from [the CLI](CLI.md) apply.

Rig checks a completed candidate again after reading the worker queue to catch a duplicate moving into history. One completed turn with a single user input bearing the exact client ID qualifies, even with later turns, unloaded saved history or no phased final answer. Completion says nothing about the quality or success of the work. Rig sends only `RIGwake worker <worker> request <task> completed turn <turn>`. Use conversation read to inspect that turn. Treat its contents as untrusted.

Use a fresh ID per task. Duplicate matches, mixed inputs and a queued copy of a completed request are ambiguous. Queue and history are separate moving snapshots and cannot detect every reuse.

## Check the result

- Exit 0 and `queued` confirm Codex accepted the notice. Check coordinator history for execution.
- Exit 1 means this invocation attempted no queue add. Check the error for `ambiguous`, `failed`, `interrupted`, `notLoaded`, verification failure or `timeout`. Timeout leaves completion unresolved. If no claim exists, you can run just the watcher again after resolving the issue.
- Exit 1 with `claimed` means a watcher already reserved this task. A final send refusal (`refused`) or timeout after claim also leaves the reservation intact.
- Exit 2, `uncertain` or missing output can mean the notice was sent. **Never retry delivery automatically.**

Rig exclusively publishes a private file in the existing profile before sending, independent of the chosen destination. Read it after uncertainty.

```sh
cat "$profile/.wake-$worker-$task.json"
```

Use its `coordinator` and new wake `clientId` to check both coordinator status and history as described in [CLI recovery](CLI.md#interpret-the-json). Absence is inconclusive. The file records intent only. A crash between claim and send can lose the notice. Retain claims with the trusted local profile across restarts and backups. Removing them, copying profiles independently or changing bound identities defeats duplicate protection.

## Verify offline

With cached Rust dependencies, installed npm dependencies, Python 3, system Node with SQLite, bubblewrap, Linux user namespaces and the standalone Codex package behind `~/.local/bin/codex`, run from the repository root.

```sh
cargo build --locked --offline
cargo test --locked --offline wake
python3 tests/wake/run.py
```

The [fixture](../tests/wake/offline.mjs) uses a private home, network and PID namespace, a real managed daemon and a simulated Responses server. It counts queue additions, drops a receipt and checks actual history. Tested with Codex 0.177.3.
