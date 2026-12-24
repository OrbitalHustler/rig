# Codex experiments

Run `./experiments/codex/run clients` from the repository root. Substitute any probe name below. Run one at a time. Each gets up to 70 seconds, 2 GiB of memory, 1.5 CPUs and nice 19. The runner needs Linux, Python 3.11+, uv, a systemd user manager, Git and standalone Codex. The managed stop also needs bubblewrap.

The real Codex app server and terminal use a private socket, home and working directory. A loopback HTTP server supplies scripted replies and controls timing. No account, shared daemon, Rig installation or live model is involved. The runner caches dependencies in `artifacts/` and discards temporary conversations except for the reboot test.

For 0.2, run `cargo build --locked --bins` followed by `./experiments/codex/run lifetime`. The [lifetime probe](lifetime.py) opens two pickers through the Rust bridge, stops and kills the real test Core during held turns, then stops the fixture service while a tool is running. The private CLI records the unit it ran in, strips the login environment and runs the native daemon at nice 19 with a 2 GiB address space limit. Cleanup targets only those recorded units.

After `cargo build --locked --bins`, run `./experiments/codex/run stable_command` to test the command shown to a sleeping chat, a running chat and a development chat across two private release selections.

## What changed our assumptions

Measured on 2026-12-23 with Codex 0.179.0 and Git 2.56.1. Counts cover the final runs, excluding exploratory trials.

| Question and probe | Observation | Consequence for Rig |
| --- | --- | --- |
| 1. `clients`, `approvals` | A passive client heard both `/new` commands. Two mid-turn joins and steers succeeded. All 24 overlapping pairs shared one turn with IDs on both messages. The API arrived first 16 times. Four approvals resolved, two after a 1.5 second gap with no clients. | Follow active threads without overriding settings. Match IDs Rig issued. A turn can contain several deliveries. Rejoin pending approvals on the same server. |
| 2. `delivery` | By the last sample, 6 of 40 messages appeared after immediate disconnect and 40 of 40 after a 2 ms delay. Reusing an acknowledged ID produced duplicates in all 40 trials. | Check both queue and history. An absent ID leaves the outcome unknown. Never resend automatically. |
| 3. `goals` | Six terminal and six automatic pauses showed no actor in goal updates or reads. Pausing again succeeded. Goal turns had no user item. | A successful pause reply alone cannot prove Rig caused the pause. See the timing test below. |
| 4. `missed` | Eight terminal turns in two gaps retained IDs, inputs, replies and completion status before and after server restart. No past completion event arrived. Reading an unloaded thread left it unloaded. | Read missed turns for every known conversation, including unloaded ones, without resuming it. |
| 5. `managed`, `shutdown`, `clients` | After restart, three daemon stops and three single TERM trials showed completed turns with an end time. Double TERM and KILL each left three interrupted turns without one. Two Escapes left interrupted turns with an end time. | A missing end time indicates a cut in these tests. It cannot identify a reboot. |
| 6. `readback` | Twenty sweeps of 50 loaded conversations took a median 57.8 ms (48.6 to 131.1). Twenty after restart with all unloaded took 67.0 ms (56.3 to 113.1). | Start with sequential reads. This times one loaded-list call and a status, goal and full turn read per conversation on one connection. Each history had one turn. Long histories and cold disks remain unmeasured. |
| 7. `workspace` | All 14 sandboxed file exchanges worked. Linked branch commits and detached commits each succeeded twice without approval. Ordinary workspace access and the four single omissions each failed twice. | Use explicit Git paths for each workspace and check the resulting commit. The object store is shared. |

### Reading a lost receipt

For each of three disconnect modes, `delivery` runs five trials per operation. We ran it twice. Each output triple counts matching queue items, history items and history items in completed turns. The samples are immediately after disconnect, 100 ms later with the model reply held, and after release. Queue and history reads are separate.

In the 2 ms unread-reply trials, all ten idle starts were in history by the second sample. All ten explicit queue additions were in the queue. All ten starts on a busy thread and ten steers were invisible in both until the turn advanced. They subsequently appeared without retry. These timings are observations, never a safe retry deadline.

### Pausing a goal twice

After reading an active goal and pausing it through the API, we typed `/goal pause` in the real terminal. All 12 repetitions sent a second `thread/goal/updated` notification. In six same-second trials, every field still matched the automatic pause receipt. In six trials three seconds later, only `updatedAt` changed. An observer can notice the extra event while connected. A fresh read alone cannot distinguish the same-second case after a gap.

### Committing in a linked worktree

Keep `workspace-write` and `on-request`. Give the thread its conversation directory and the real worktree as workspace roots. For worktree `worker` on branch `worker/task`, the smallest passing set we tested adds four paths to `sandbox_workspace_write.writable_roots`. Resolve each to an absolute path under the common Git directory.

- `worktrees/worker`
- `objects`
- `refs/heads/worker`
- `logs/refs/heads/worker`

Reserve a separate branch prefix per worker. Detached HEAD needed only the first two directories and did not update a branch. Neither arrangement isolates the shared object store. Git emitted a `packed-refs.lock` diagnostic even with exit zero. The probe checked the committed file, reflog, unchanged main branch and `git fsck --strict`. Other Git operations and repository layouts remain untested.

### Real reboot still pending

Run `./experiments/codex/run reboot`, restart normally within 45 seconds of READY, then run the same command again. The script never initiates a reboot. It keeps its private state in `artifacts/codex-reboot/`, checks the Linux boot ID and reads the original turn.

## Act

Run `cargo test --locked -p rig-pages --lib messaging::act`. Use the rig_pages libtest executable printed by Cargo as the argument to `python -B experiments/codex/act.py` with the lab dependencies from `run`. Run from a short checkout path for Unix sockets. This uses Codex 0.179.0, the private lab's local model, synthetic conversations and a temporary SQLite database. The ignored Rust entry requires the lab marker and checks the private home. This entry is test-only. Core registers Act for the admitted Window.

Run `cargo build --locked --bins` and then `python -B experiments/codex/act_window.py` from the checkout with the same dependencies. The disposable Window fixture speaks to the real Core with an invented profile and a private Codex. It restarts between saving and reading a draft, stalls a provider call across a page save, submits and replays text, removes a queued message, stops and resumes. Removing a queue entry separately leaves a dashboard issue until the matching item appears. A stale click cannot answer a command. Deny and Allow are checked against the command's actual output.

The socket relay counts actual starts, steers and queue adds. On each submission a second connection to SQLite must already see Pending and the matching client ID. Kill the test process before and after the claim, after writing but before the caller receives a reply, after receipt and after saving. Before claim the draft survives. After claim replay the same request, then reconcile by reading. A committed attempt with no call becomes Unknown. A busy turn keeps the submission in the queue for this measurement.

Replay 25 pairs of start and steer after changing the observed state between preparation and claim. Require one call per ID and both messages in each pair in the same turn. A separate stale steer must get a proven refusal, preserving the words. Drop page two after 100 items and check that the diagnostic survives until a complete read. Direct trials exercise queue, delete, stop and both approval decisions. Only Allow should write the disposable receipt. A rejection in the private daemon log is expected on Deny.

For the original step 2 handoff, use the checkout at `a7e3894`, which still sends terminal messages straight to Codex. Run `python -B experiments/codex/act_switch.py --prepare`, then `CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked --offline --manifest-path artifacts/act-cut/Cargo.toml --bins`, then `python -B experiments/codex/act_switch.py`. Only the disposable build has kill points. Run `CARGO_TARGET_DIR=$PWD/artifacts/act-cut/target python -B experiments/codex/act_window.py` on that build too. Every action sees a passive watch in catch-up once its provider connection opens, including Stop, Resume, Remove, explicit Retry and approval decisions. Compare writes with messages for the Window and command, killing Core or the caller at each boundary. The Window trial also keeps an approval open through changes to 90 other conversations and counts permission lookups.

## Together

After `cargo build --locked --bins`, run `./experiments/codex/run together`. The [pilot](together.py) creates two workers through the CLI, waits under regular workspace permissions, ends its turn and reads both results from one wake. Core dies twice. Check one Act attempt for the pilot and no third turn.

Run `./experiments/codex/run teams` for [three levels of delegation](teams.py) with private Codex. Two pilots add workers under ordinary workspace permissions and replay each add. The middle pilot waits, the director does not. After a stop with Core offline, each pilot should receive exactly one notice across two restarts.

Run `./experiments/codex/run messages` for [an immediate assignment](messages.py), replay and wait. Kill Core with two notes and one report ready. The pilot gets one turn and the person’s message stays open.

Run `./experiments/codex/run terminal_send` for [terminal delivery](terminal_send.py). A private Codex receives one copy per client ID, including after unload, a busy turn, an interruption, Pause wakes, an active goal and a Core kill.
