# Codex experiments for step 0.1

Run `./experiments/codex/run clients` from the repository root. Substitute any probe name below. Run one at a time. Each gets up to 70 seconds, 2 GiB of memory, 1.5 CPUs and nice 19. The runner needs Linux, Python 3.11+, uv, a systemd user manager, Git and standalone Codex. The managed stop also needs bubblewrap.

The real Codex app server and terminal use a private socket, home and working directory. A loopback HTTP server supplies scripted replies and controls timing. An API client plays Core's part. No account, shared daemon, Rig installation or live model is involved. The runner caches dependencies in `artifacts/` and discards temporary conversations except for the reboot test.

## What changed our assumptions

Measured on 2026-12-23 with Codex 0.179.0 and Git 2.56.1. Counts cover the final runs, excluding exploratory trials.

| Question and probe | Observation | Consequence for Rig |
| --- | --- | --- |
| 1. `clients`, `approvals` | A passive client heard both `/new` commands. Two mid-turn joins and steers succeeded. All 24 overlapping pairs shared one turn with IDs on both messages. The API arrived first 16 times. Four approvals resolved, two after a 1.5 second gap with no clients. | Follow active threads without overriding settings. Match IDs Rig issued. A turn can contain several deliveries. Rejoin pending approvals on the same server. |
| 2. `delivery` | By the last sample, 6 of 40 messages appeared after immediate disconnect and 40 of 40 after a 2 ms delay. Reusing an acknowledged ID produced duplicates in all 40 trials. | Check both queue and history. An absent ID leaves the outcome unknown. Never resend automatically. |
| 3. `goals` | Six terminal and six automatic pauses showed no actor in goal updates or reads. An automatic pause of an already paused goal succeeded, then automatic resume returned active. Goal turns had no user item. | Even a successful pause reply cannot prove Rig caused the pause. Keep an ambiguous pause until the user resumes. |
| 4. `missed` | Eight terminal turns in two gaps retained IDs, inputs, replies and completion status before and after server restart. No past completion event arrived. Reading an unloaded thread left it unloaded. | Read missed turns for every known conversation, including unloaded ones, without resuming it. |
| 5. `managed`, `shutdown`, `clients` | After restart, three daemon stops and three single TERM trials showed completed turns with an end time. Double TERM and KILL each left three interrupted turns without one. Two Escapes left interrupted turns with an end time. | A missing end time indicates a cut in these tests. It cannot identify a reboot. |
| 6. `readback` | Twenty sweeps of 50 loaded conversations took a median 57.8 ms (48.6 to 131.1). Twenty after restart with all unloaded took 67.0 ms (56.3 to 113.1). | Start with sequential reads. This times one loaded-list call and a status, goal and full turn read per conversation on one connection. Each history had one turn. Long histories and cold disks remain unmeasured. |
| 7. `workspace` | All 14 sandboxed file exchanges worked. Linked branch commits and detached commits each succeeded twice without approval. Ordinary workspace access and the four single omissions each failed twice. | Use explicit Git paths for each workspace and check the resulting commit. The object store is shared. |

### Reading a lost receipt

For each of three disconnect modes, `delivery` runs five trials per operation. We ran it twice. Each output triple counts matching queue items, history items and history items in completed turns. The samples are immediately after disconnect, 100 ms later with the model reply held, and after release. Queue and history reads are separate.

In the 2 ms unread-reply trials, all ten idle starts were in history by the second sample. All ten explicit queue additions were in the queue. All ten starts on a busy thread and ten steers were invisible in both until the turn advanced. They subsequently appeared without retry. These timings are observations, never a safe retry deadline.

### Committing in a linked worktree

Keep `workspace-write` and `on-request`. Give the thread its conversation directory and the real worktree as workspace roots. For worktree `worker` on branch `worker/task`, the smallest passing set we tested adds four paths to `sandbox_workspace_write.writable_roots`. Resolve each to an absolute path under the common Git directory.

- `worktrees/worker`
- `objects`
- `refs/heads/worker`
- `logs/refs/heads/worker`

Reserve a separate branch prefix per worker. Detached HEAD needed only the first two directories and did not update a branch. Neither arrangement isolates the shared object store. Git emitted a `packed-refs.lock` diagnostic even with exit zero. The probe checked the committed file, reflog, unchanged main branch and `git fsck --strict`. Other Git operations and repository layouts remain untested.

### Real reboot still pending

Run `./experiments/codex/run reboot`, restart normally within 45 seconds of READY, then run the same command again. The script never initiates a reboot. It keeps its private state in `artifacts/codex-reboot/`, checks the Linux boot ID and reads the original turn.
