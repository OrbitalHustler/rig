# Wait for conversations

Send work once with [conversation send](CLI.md#send-a-message). From the pilot’s active Codex turn in its original working directory, name the conversations to wait for. You can use numbers, Rig addresses or Rig UUIDs. Imported conversations can be pilots and targets.

```sh
request=$(cat /proc/sys/kernel/random/uuid)
rig conversation wait 2 3 --in 20m --request-id "$request"
```

An imported pilot adds `--profile DIR` to `add`, `send`, `wait` and `read`. Run `rig whoami --profile DIR` to verify the binding. If the sandbox blocks access before dispatch, ask to allow that command once. The project receives no files. See [targeted reads](CLI.md#use-a-conversation) for collecting news alongside a transcript.

Save the request UUID before running the command. The duration is optional and accepts positive whole seconds, minutes or hours (`30s`, `20m`, `1h`). A timer by itself works too. A wait follows conversations. Use the message client ID to check which assignment a turn answered.

## Team reports

Use [conversation add](CLI.md#delegate-to-another-conversation) for work that should report back to you. The dashboard nests workers under their pilot. In a request to switch pilots, check the worker, both pilots and the reason, then choose **Keep pilot** or **Change pilot**. The change applies to future stops. Past results stay with their original recipient.

Each new result goes to the pilot once it can accept a turn. The pilot can also collect it with `conversation read`. A report can wake an idle pilot with no wait, or satisfy a wait for other work. A single turn carries all new reports, including distinct finishes by the same worker. A matching wait adds no duplicate. Other watchers keep their own positions. Permission requests and interrupted work still need Mathieu.

## Deliver waiting messages

Core gathers work when the recipient is idle. Your **When it has time** messages go first, then agent and terminal messages in arrival order, alongside any ready notice and team results. Even an idle conversation needs Rig running for this delivery. Closing the window leaves Core running. Quitting Core leaves pending items on disk until the next start. Codex keeps any entries already in its queue.

**Pause wakes** holds automatic work while your own words can still go out. **Stop** holds the conversation itself. Resume it to accept new work. Marking an interruption Done never resumes the conversation. An agent can read its own news while working without pulling your deferred text into the current turn.

In the chat, waiting messages sit just above the composer. You can remove your own while they wait. Once delivered, the original messages and team results appear together at the turn that received them. Expand **What Codex received** for the exact text.

## Keep a wait running with the desktop closed

- With `waiting: true`, **end the turn**. No terminal process needs to keep running. Core waits for the declaring turn to finish. The first result or deadline triggers one wake. It names each worker with news once, using its latest observed result, turn and closing words at claim time.
- With `waiting: false`, read the returned notice now. A held conversation may need Mathieu. An accepted answer always replaces the previous wait, even when it returns immediately. A refusal says which earlier wait still stands. Repeating a request UUID returns the original answer, including a refusal.
- `rig conversation read` checks the caller’s wait. `rig conversation read 2` also reads the latest transcript page. Direct answers and proof of delivery advance only this caller’s position. Each pilot has its own position for each worker. A queue receipt alone cannot mark a result read. Starting a new turn or removing a queued wake cancels the old delivery. The pilot can still read news that was ready.
- If a command returns exit 2, check the wait and, if necessary, repeat the identical command with the same request UUID. Never send another assignment to recover a wait. If delivery itself is uncertain, inspect **Check delivery** and the conversation in Rig. The pilot can still read its saved results. Rig never automatically repeats an uncertain send.

Core refuses cycles and waits with no work, timer or human action available. A worker interrupted during a wait stays held for Mathieu to resume or mark **Done**. Done releases existing waiters. Undo does not recall a notice.

**Pause wakes** holds automatic delivery across restarts while observation and running work continue. Choose **Resume wakes** to continue. A pause of automatic wakes also cancels permission to continue goals automatically.

If the pilot has an active Codex goal, Core requests a pause. Rig can continue the unchanged goal once the news enters the conversation, provided Core watched continuously and nobody intervened. A restart, a lost connection or a human action leaves the goal paused. The wake still arrives. In Conversations, check the objective beside **Goal paused** and choose **Continue goal**. If the pause was never confirmed, check the goal in Codex.

## Installed Core on Linux

Opening [Rig](LAUNCHER.md#start-and-check-core) starts or verifies one transient systemd user service for the profile. The launcher exits. Core keeps checking waits after the editor closes and resumes pending checks after a restart. The service manager retries failures after two seconds, up to three starts in one minute. If recovery stops, open Rig again and check the incidents in the lower left.

## Rig Core in the KDE tray

Closing the editor leaves the Rig mark in the tray. Right-click **Quit Rig Core** to close the editor and stop Core. Rig saves pending page edits, unsent replies and workspace state first. If the editor refuses to close, resolve the failed save in the window and use **Retry Quit Rig Core**. Core keeps running on refusal.

While admitted work finishes, the mark turns amber and the menu reads **Stopping Rig Core…**. A successful Quit cancels earlier opens and scheduled service retries. Open Rig again to start a new session. Herdr and native conversations continue independently.

Manual `rig-core serve` stays headless. Managed Core retries watcher registration on the session bus. KDE controls placement and visibility.

To exercise this without touching the desktop, use Linux with D-Bus, Python dbus and PyGObject, a filesystem supporting file leases, Node and the desktop build dependencies. From a checkout with npm dependencies installed, run `mise run desktop-build` then `python3 -B tests/wake/tray.py`. The fixture creates a private bus, a test watcher and disposable profiles. It drives the exported menu and a headless Electron editor. It does not test panel placement.

## Verify offline

Build the debug binaries with `cargo build --locked --bins` and run `./experiments/codex/run together`. The [private pilot](../experiments/codex/together.py) starts two workers against a local scripted model. After Core is killed, both workers finish. On restart the pilot reads both results from one notice. A second restart must leave exactly one wake.

Run `./experiments/codex/run imports` for [two imported pilots](../experiments/codex/imports.py) in one checkout, denied access and recovery after losing a reply.

The [storage tests](../desktop/src/conversations/together/tests.rs) cover competing waits, deadlines, replay, held turns, Done, goal changes, and direct recovery after an uncertain delivery.
