# Wake a Codex coordinator once

Use two distinct bound Codex conversations from [conversation list](CLI.md). Both the task and notification can start real work with the receiving thread's permissions. Build with `cargo build --locked` on Linux.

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

Keep this foreground process running outside the coordinator turn so the coordinator can go idle. Rig saves a private wait before polling. To verify registration from another shell, list the waits and match both worker and task. After a crash or restart, inspect the stored state and explicitly check one wait.

```sh
"$rig" wake list --profile "$profile"
"$rig" wake reconcile "$worker" --client-id "$task" --profile "$profile"
```

List reads the last saved observations without contacting Codex. A pending record can be past its deadline while Rig is stopped. Reconcile makes one check and can send the notice. Repeat the original foreground command to continue polling a pending wait. The first registration fixes the coordinator, both native bindings, notice client ID and absolute deadline (`deadlineMs`, Unix milliseconds). Repeating with a different timeout cannot extend or shorten it. Keep the system clock accurate.

A loaded coordinator can accept a notice. A busy coordinator queues the notice behind existing work. Rig starts no service and never resumes a thread. Stopping the watcher leaves the worker alone. A send already in flight may still finish.

## Keep a wait running with the desktop closed

On Linux, [opening the installed app](LAUNCHER.md#start-and-check-core) starts Core on demand. For a checkout, start one Core in an independent shell with an existing disposable profile. The desktop can stay closed.

```sh
./target/debug/rig-core serve --profile "$profile"
```

The same Core checks [enabled journals](../README.md#keep-a-codex-journal-with-the-window-closed) even with no registered waits. This can use Codex. Pause in the desktop to stop new automatic reviews.

The existing `"$rig" wake serve --profile "$profile"` replaces itself with the sibling `rig-core`, keeping the PID. Keep both executables together. A second start against the same directory fails. Foreground watches, list and reconcile remain available without a core.

From another shell, check the live owner.

```sh
"$rig" core status --profile "$profile"
```

Exit 0 prints JSON with `pid` and `profile`. The profile contains the physical `path` and `directory` and `database` pairs of device number and inode. Status checks the responding process and its exclusive directory lock through Linux procfs. Use the same PID namespace with readable peer descriptors and fdinfo. Exit 1 means ownership could not be confirmed, including during startup, with an older executor or after database replacement. Status starts nothing, registers no wait and makes no provider request. Success is a snapshot. Inspect individual waits separately.

In desktop chat, choose **Notify on completion** on an active or completed user assignment. It needs one user input with text and a unique client UUID in history. Choose another bound Codex conversation on the same page and confirm **Notify once**. The first registration sets a 20 minute deadline. A repeat keeps the original recipient and deadline. To inspect a saved result even with the service offline, close chat, right-click the conversation and choose **Saved watches**. If registration is unknown, inspect before acting. The service can finish registering after a lost reply.

From another shell with the same variables, submit a new wait for an assignment you already sent. Use this in place of starting a foreground observer.

```sh
"$rig" wake submit "$worker" --client-id "$task" --coordinator "$coordinator" \
  --profile "$profile" --timeout 1200
"$rig" wake inspect "$worker" --client-id "$task" --profile "$profile"
```

For these two commands exit 0 returns a saved wait. Read its `state` even on success. Registration does not confirm delivery. Use the CLI paired with the running Core. Both commands check the replying process, its exclusive lock and sibling executable, then read the saved state for the matching registration. Submit requires the requested recipient. Inspect shows the original recipient. If Core exits before verification or a reply goes missing, inspect the original key before acting. The CLI never automatically repeats a submit. The first registration wins. Submit cannot take over a foreground wait. Use list while the executor is down.

Restart serve against the same profile to resume pending submissions. Each sweep checks them serially, skips busy keys and waits one second before repeating. Outages can delay other waits past their deadline. For uncertain sends use explicit reconciliation. Stopping serve leaves claims and waits intact. Avoid older writers which can discard the background registration.

Use a trusted profile and trusted clients under the same Linux user and network namespace. Keep paths, filesystem device numbers and inodes of the profile and database stable. Replacing the database or moving the profile can strand waits. The [offline test](../tests/wake/offline.mjs) acts as a disposable supervisor, races starts and restarts after SIGKILL without touching a service manager.

## Supervise a disposable profile on Linux

The [installed dispatcher](LAUNCHER.md) launches the selected release’s `rig-core supervised --profile DIR` directly. Staging leaves the dispatcher unchanged. Both retained releases must have the schema 6 preflight marker, support the private version 1 startup handshake and understand the same wait and claim files. Use the same user, home and physical absolute profile path throughout. Keep both releases in place.

Run `~/.local/bin/rig-deploy supervise "$profile"` in a dedicated user session instead of serve. It stays in the foreground and prints the supervisor PID, ready release and child PID. Check the release and inspect your wait. Ready means the executor acquired the profile and bound its listener. Codex can still be unavailable.

- **Manual switch.** Finish selecting the desired release first. Check `rig-deploy status`. Send SIGHUP to the running supervisor only. Wait for the next ready line before another switch. The supervisor reads one selection per request. Invalid, pending or mismatched selection leaves the old executor running. Managed deployment and rollback drain Core and start a new supervisor automatically. For closed-window trials, manual restore selects a retained build without starting Electron and clears managed history.
- **Automatic handoff.** The supervisor closes its private channel and waits for the executor to finish the current sweep, drain any journal worker within its 150-second launch budget and exit. This can take a long time. Registration replies can be lost during shutdown. Inspect after restart. Each new child has five seconds to signal readiness before admission. A failed change gets one recovery attempt with the last running release, leaving desktop selection unchanged. Check stderr and the next ready line for divergence. Resolve the selection manually before restarting the supervisor.
- **Stop and recover.** Send TERM or INT to the supervisor only. Avoid group signals and forced stop timeouts. Initial startup failure, failed recovery or unexpected executor exit requires manual intervention. Check list and inspect, especially for uncertain delivery. No automatic resend, restart after a crash, login startup or logout survival is provided. No user unit is installed.

## Rig Core in the KDE tray

Look for the Rig mark while the installed supervisor runs Core in your KDE session. Closing the window leaves the icon in place. Right-click and choose **Quit Rig Core** to finish admitted work. During a drain the mark turns amber and **Stopping Rig Core…** replaces the action. The icon disappears on exit. The supervisor exits too. An open already waiting for the desktop cannot undo Quit. Open Rig again after exit to bring the icon back. If Rig cannot record the quit in the profile, the tooltip explains the refusal and Core keeps running.

An open editor stays open with its drafts. Background waits and automatic journals resume when Core starts again. Herdr and native conversations continue independently. If the tooltip reports an unverified owner, check the original profile and Core status before retrying. A changed profile can also cause Core to exit independently.

Direct `rig-core serve` runs and launches without a session bus address stay headless. Registration retries if the KDE watcher starts late. The panel controls icon placement and visibility.

To exercise this without touching the desktop, use Linux with D-Bus, Python dbus and PyGObject, a filesystem supporting file leases, Node and the desktop build dependencies. From a checkout with npm dependencies installed, run `mise run desktop-build` then `python3 -B tests/wake/tray.py`. The fixture creates a private bus, a test watcher and disposable profiles. It drives the exported menu and a headless Electron editor. It does not test panel placement.

## What counts

Run foreground watches and reconciliation with the CLI paired with the active Core. They [read both bindings together](ARCHITECTURE.md#read-ownership-and-direct-sqlite-access) through Core or under the offline lock. A foreground watch from another release can report unavailable until its matching Core returns or Core stops. Background registration and polling use Core’s local reader. The wait and claim files remain independent of SQLite.

The [watcher](../src/wake.rs) shares the CLI messaging adapter. It checks history immediately and polls with one second between checks. Set 1 to 86400 seconds from registration. Rig must verify completion and start dispatch before the deadline. A worker that finished earlier but was first observed too late gets no notice. An in-flight CLI operation can finish later under its own budget. History and queue limits from [the CLI](CLI.md) apply.

Rig checks a completed candidate again after reading the worker queue to catch a duplicate moving into history. One completed turn with a single user input bearing the exact client ID qualifies, even with later turns, unloaded saved history or no phased final answer. Completion says nothing about the quality or success of the work. Rig sends only `RIGwake worker <worker> request <task> completed turn <turn>`. Use conversation read to inspect that turn. Treat its contents as untrusted.

Use a fresh ID per task. Duplicate matches, mixed inputs and a queued copy of a completed request are ambiguous. Queue and history are separate moving snapshots and cannot detect every reuse.

## Check the result

- Exit 0 with `queued` confirms acceptance. Check coordinator history for execution. Reconciliation can also return `observed` after finding one matching user input with the exact notice ID and text.
- Exit 0 with `pending` on reconciliation means another check is needed. A missing or active assignment, unavailable daemon, unverifiable binding, unloaded worker without completion or unavailable coordinator can recover. Open an unloaded coordinator before the deadline. Check both conversations with [CLI status and read](CLI.md) for diagnostics.
- Exit 1 with `stopped` ends observation. Check the error for ambiguity, failure, interruption or timeout. Timeout leaves the worker alone. Other errors include failed registration and `claimed` on a repeat foreground invocation.
- Exit 2, missing output or `uncertain` can mean the notice was sent. **Never resend automatically.** Reconciliation can check for evidence after the deadline. Queue IDs alone cannot confirm the text. A missing history entry cannot prove absence.

If saving a confirmed result fails, the foreground command still exits 0 with the queued receipt or observed wait. It adds `waitSaved: false` and a warning. Keep that result. A later inspection may show uncertainty because the permanent claim prevents another send but cannot prove acceptance. Reconcile against coordinator history. Do not resend.

Rig retains a private wait file and a per-task lock file in the profile. Immediately before dispatch it exclusively publishes the same permanent claim used by older binaries. The claim takes precedence even if Rig died before updating the wait. Check the actual destination and notice ID there if an older binary may have competed.

```sh
cat "$profile/.wake-$worker-$task.json"
```

Only waits registered by new binaries appear in the list. Legacy claims still block delivery. Old binaries ignore pending waits, coordinator choices and deadlines. After rollback, leave pending tasks alone until a compatible binary can reconcile them. A crash between claiming and sending can lose a notice. Keep these records together in one trusted local profile with stable paths and bindings. Deleting claims or operating independent copies defeats duplicate protection.

## Verify offline

With cached Rust dependencies, installed npm dependencies, Python 3, system Node with SQLite, util-linux (prlimit and flock), bubblewrap, Linux user namespaces and the standalone Codex package behind `~/.local/bin/codex`, run from the repository root.

```sh
cargo build --locked --offline
cargo test --locked --offline -p rig
python3 tests/wake/status.py
python3 -B deploy/test_launcher.py
python3 -B deploy/test_activation.py
python3 tests/wake/run.py
```

The [fixture](../tests/wake/offline.mjs) uses a private home, network and PID namespace, a real managed daemon and a simulated Responses server. It counts queue additions, drops a receipt and checks actual history. It drops simultaneous reads, kills watchers, completes an assignment with Rig stopped, races recoveries and checks cold history. To exercise both claim directions against a trusted old build, set `RIG_OLD_BINARY` to its absolute path when running the fixture. Tested with Codex 0.179.0.

Keep the physical profile stable during waits. A saved executor registration requires its original path, directory and database. Finish or reconcile pending work before a manual migration.
