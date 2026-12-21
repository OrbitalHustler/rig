# Single automatic journal review on Linux

From one immutable release, start a fresh process with an empty environment
except for the trusted absolute HOME and ELECTRON_RUN_AS_NODE=1. Use the
release as the working directory. Pass the arguments directly without a shell.
The equivalent command is

```sh
env -i HOME="$HOME" ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron \
  desktop/journal-review.cjs "$physical_profile" "$rig_uuid" "$setting_version"
```

Use an existing canonical profile directory and the Rig UUID and version UUID
from the same `journalAuto next` result. Keep profile, native home and release
paths stable. Close stdin. No window, discovery, retry or manual override runs.
Use the same Linux user and network namespace for every client. An automatic
worker holds a profile-scoped abstract socket. Manual and automatic workers
hold a separate socket for each attempt. A surviving owner blocks resolution
even after Core exits. Drain older prototype clients before switching.

The [worker](../../desktop/journal-review.cjs) uses the [shared journal
pipeline](../../desktop/journal.cjs) and the same release's `rig-core bridge` and `rig` commands.
SQLite verifies binding, enabled version, observation and absence of a hold
at claim. Pause prevents new claims. An admitted review can finish after pause.

Each automatic check recomputes eligibility from the saved observation and
verified turn headers, including after restart. Review five or more new
completed turns immediately. With one to four, wait until five minutes after
the last completion. A trailing in-progress turn prevents idle review but
does not count toward or block the five completed turns. Other unfinished
turns block the range. Manual desktop review can take any new completed
prefix under the same gap rules. Quiet advances observation while retaining
the excerpt since the last publication.

Codex 0.179.0 reports optional `completedAt` in Unix seconds. Verified with
the experimental `ThreadTurnsListResponse` schema and a simulated model in
a private network. The `thread/turns/list` header with `itemsView: notLoaded`
fell between the wall clock readings bracketing the turn in seconds.
`rig conversation turns` preserves positive integer completion times on
completed headers only. An absent, invalid or future last completion time
cannot establish idle. A later check can still qualify by count. Timing
does not enter the keeper excerpt or the published source fingerprint.

Read stdout through EOF and wait for exit. Expect one JSON line such as
`{"outcome":"published"}` and status 0 for these outcomes.

| Outcome | Meaning |
| --- | --- |
| published | Confirmed Markdown append |
| quiet | Confirmed observation with no entry |
| current | No new completed work |
| deferred | New work below both thresholds. Check again later. No excerpt read or claim |
| incomplete, tooLarge | Gap or excerpt limit prevented generation |
| refused | Invalid request or disabled or stale consent |
| held | Existing attempt, possibly still running |

`unavailable` exits 1. Treat any failure, missing or invalid receipt or forced
exit as uncertain. Read journal and automatic status again. A matching commit
clears its claim atomically. An unresolved claim blocks further generation
even with newer turns. Never clear it automatically. After the owner exits the
existing explicit resolution pauses the journal. Retrying may repeat usage.

## Shutdown

Start in a private process group. Signal the worker PID alone with SIGTERM
or SIGINT. Reads, claim and keeper are cancellable. A dispatched commit drains.
Wait for exit even after receiving a result. Each of at most eight Rust calls
has an eight-second timeout and 8 MiB output limit. Generation has a 60-second
limit and a separate Bubblewrap session with parent-death cleanup. Allow ten
seconds for graceful shutdown. Enforce an outer deadline of 150 seconds from
launch, kill the worker group on overrun and reap the worker. Parent loss alone
does not signal the worker.

## Offline verification

After `npm ci`, `node_modules/.bin/install-electron` and `cargo build --locked`,
run `node --test desktop/journal-{review,bridge,auto}.test.mjs desktop/cli/range.test.mjs` in Bash or Zsh.
The [process tests](../../desktop/journal-review.test.mjs) require Linux procfs,
Bubblewrap with user namespaces and /usr/bin/node. They include [Core integration](../../desktop/journal-core.mjs) and simulate the history
daemon and keeper RPC in disposable homes with real binaries and SQLite.
