# One journal keeper for two workers

From the repository root on Linux, with Bubblewrap, user namespaces, Python 3,
system Node with SQLite and a standalone Codex package at `~/.local/bin/codex`, run

```sh
cargo build --locked --bin rig
python3 experiments/journal/run.py
```

The launcher gives the real Codex daemon a temporary home and an isolated network
with a loopback Responses server. It mounts the package, system tools, Rig and
the script read-only. There is no fallback to a live model. The run prints
fixture IDs and the journal, then discards the namespace, processes and files.

## What happened on Codex 0.179.0

On a minimal schema 6 page, the Rig CLI created three distinct conversations.
Both workers had outstanding model requests when both [waits](../../docs/WAKE.md)
reported active assignments targeting the same keeper. The trial killed both
foreground watchers before releasing the answers. It then gave the first worker
a newer, uneventful turn.

Recovery used a fresh CLI process for each reconciliation. The keeper received
two separate turns on one native thread. The earlier finding about duplicate
token refresh produced one entry in `nodes/1/journal.md` with the Rig worker,
assignment client ID and native turn ID. The second worker's routine answer
included an instruction to overwrite the page. Its keeper turn returned
`skip`. The original Markdown in SQLite kept its emphasis and CRLF endings.

Two more passes returned the same queue receipts. The script checked completed
history, empty queues and exact journal contents each time. Reapplying the
first decision found the existing entry. The quiet decision did no file work.

## What controls would need to show

- **Source and destination.** Show the worker, assignment, exact turn and keeper.
  Following the latest answer would have missed the finding. These are two
  one-shot registrations. Later work needs its own trigger.
- **Delivery and result.** A queued receipt survives replay. Verify the keeper
  turn separately and distinguish a quiet success from a failed publication.
  This trial stops watchers before dispatch. It serializes recovery and keeps
  the daemon running. It leaves simultaneous keeper deliveries, daemon restart
  and lost send receipts untested.
- **Access.** The scripted server reads the two authorized fixture histories
  through Rig and matches exact notices and fixed answers. It simulates both
  workers and the keeper's judgment. The harness publishes only the validated
  decision. No model invokes tools. Whole-history reads and a shared directory
  give no per-turn or per-file permission guarantee. A real control would need
  separate read and write grants. No forks or context isolation were tested.
- **File conflicts.** One trusted writer creates a private file exclusively
  and requires identical contents on replay. A different file fails the run.
  This tests one entry only. It assumes stable paths and leaves symlink attacks,
  concurrent editors, partial writes and crash durability untested.
