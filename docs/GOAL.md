# Finish Core lean, simplify, then hand back for real use

## Why we are changing course

Rig Core is the right foundation, so keep it. One owner process per profile for background work, journals and waits that survive the desktop closing, and explicit unknown outcomes for provider actions are what the product needs.

The recent rounds went too far, though. Most findings and fixes guarded against conditions that cannot occur in supported personal-beta use: profile or database files replaced while Rig runs, and malformed input re-validated deep inside writers that only our own callers reach. #68 took nine review rounds. About 26k lines were added from Dec 20 onwards, and every guard is now maintenance cost. Meanwhile nobody has used Rig for a real morning of work. The release test in docs/PLAN.md is still unchecked and the friction log has three entries.

The goal now is a smaller, clearer system with the same user-facing guarantees, handed back quickly so real use can decide what comes next. Deleting code that protects only unsupported scenarios is success, not regression.

## Supported-use contract

This contract is the scope for all implementation, review and testing. Step 1 makes AGENTS.md its single owner.

**In scope.** Failures here must be handled correctly:

- One profile, used by the desktop, CLI, Core, Herdr sidebar and launcher from the same current release, including concurrently.
- Death of any process at any point: desktop, Core, CLI, worker, Herdr, the Codex daemon. Also power loss and OS restart, followed by recovery on the next launch.
- Provider and network failures: lost replies, timeouts, daemon restarts, refused requests.
- Release staging, activation, rollback and backup through rig-deploy.
- Access boundaries: a caller without proof of access cannot read or act through Core.
- I/O errors on Rig's own writes, such as a full disk or denied permissions. Report them honestly and keep the user's text. Do not build recovery machinery for them.

**Out of scope.** Do not guard, test, ticket or document these beyond one statement in the contract:

- Any process other than a Rig component creating, modifying, replacing, moving, deleting or restoring files inside the profile while any Rig component runs. That covers users editing by hand, the sqlite3 shell, sync tools, backup restores and editors. The rule for users is: Rig owns the profile while it runs.
- A database hand-edited or corrupted beyond what SQLite recovery and the startup integrity check already handle.
- Malformed input crossing an internal boundary between Rig components. Validate user-supplied input once, where it enters (CLI arguments, renderer requests through preload, provider replies), then pass typed values inward.
- Mixed versions, older builds and migration from them (already excluded in AGENTS.md).
- Scale beyond a personal profile until pain is measured in real use.

**Structural guarantee replacing per-call checks.** Core holds the exclusive owner lock for a profile, clients hold shared locks, and the launcher takes the exclusive lock and drains clients before it replaces files. Verify a profile's identity once, when a process opens it. Do not re-verify on every request. If a supported path turns out to replace files while a client runs, fix that path so it drains and locks first. Do not compensate with scattered rechecks.

## Blocking bar and review policy

- A finding blocks only with a reproduction, or a precise call path through current code, that starts from a supported action and ends in a user-visible consequence. "Another process could replace the file" is not a path.
- A finding whose only path needs an out-of-scope precondition is closed as out of scope. It gets no follow-up item, no test and no doc note.
- Rounds: one full review, then one focused verification of the corrections. If focused verification finds a new blocker that meets the bar, fix it and verify that fix alone. Never start a third round of any checkpoint without asking Mathieu. Suggestions never trigger a round.
- Every review brief you write must include this contract and blocking bar verbatim. It must also state that removing a protection for an out-of-scope scenario, together with its tests, is intended and is not a "weakened check". Reviewers who lack the contract will try to restore the guards.
- Keep work proportional. A doc-only or mechanical change needs a self-check, not an independent review.

## What must keep working (do not remove)

- The draft queue: Saved appears only after commit, drafts survive failed saves, retry is explicit, and pending edits are drained before tree writes and close.
- Explicit outcomes for provider actions: not sent, rejected, succeeded, unknown. Rig never resends automatically after an unknown outcome. Client IDs and request UUIDs stay idempotent, and replay returns the original result.
- Exactly one notice per wake. No duplicate provider request for a journal review. Recovery and catch-up after Core restarts.
- One Core per profile, the owner and shared locks, drain on quit, and tray behavior.
- The launcher's drain, backup, activation, rollback, SQLite recovery of a private copy, and startup integrity and schema checks.
- Caller access proof for Core reads (#50, #53).
- Validation of user input at its entry point (see the contract). Consolidate rules duplicated further in, but do not drop them.

## Work plan

Steps 1 and 2 can run in parallel. Step 3's inventory can start in parallel too, but no deletion lands until #61 is merged.

### Step 0: install this brief

1. Replace docs/GOAL.md with this brief verbatim (everything between the markers), then append a `## Ledger` section (format below).
2. Reconcile in-flight work as the previous goal's "Resume safely" did. Use exact request IDs against worker status, queue, history, registered wakes, git and review reports. Record the actual state in the ledger. #60 is merged at e1a029b. A #61 worktree exists at /home/matt/.local/share/rig/nodes/61/rig on beta/core-bridge-61.
3. Commit docs/GOAL.md alone. Update #13, #47, #58, #60 and #61 in the active profile with a one-line pointer to the new goal.

Done when: GOAL.md holds the brief and an accurate ledger, the commit has landed on local main, and the tickets point to it.

### Step 1: put the policy where workers and reviewers read it

Edit existing text. Add no parallel document, and the net size of the docs should go down.

- **AGENTS.md** ("Iterate quickly on the personal beta"): becomes the single owner of the supported-use contract and the structural guarantee.
- **docs/REVIEW.md**: "Decide what must change" currently says to "record the limit and the trigger for revisiting it" for unsupported manipulation. Change it to: close it as out of scope, with nothing recorded. "When to repeat a review": add the round cap and the ask-before-a-third-round rule. "When confidence becomes misleading": state that removing an out-of-scope protection together with its tests is not a weakened check.
- **.agents/skills/rig-review** (SKILL.md, perspectives.md, references/) and **.agents/skills/rig-design**: link to the contract and require it in every brief. The Correctness perspective asks about supported actions only.
- **docs/ENGINEERING.md** ("Keep operations correct across interruption", "Test the behavior that could break"): align with the contract. Do not add tests for out-of-scope preconditions.
- **README.md**: one plain sentence telling users not to modify, move or restore the profile while Rig runs. Mathieu has an uncommitted one-line change in README.md: keep it, and do not commit or stage his line with yours unless he asks.

Done when: a fresh worker reading AGENTS.md and the review skill would reject a "database swapped mid-request" finding without needing to ask. Self-check, then commit.

### Step 2: finish #61 minimally

The goal is a single storage path through Core and retirement of the standalone `rig-pages` executable. Verify a fresh install, concurrent desktop and CLI use, and restart. Add no new protections. If a worker is already on #61, send it this contract and the blocking bar, and tell it to drop any in-progress work that serves only out-of-scope scenarios. Review under the new policy, then merge to local main.

Done when: `rig-pages` is gone, the verification above passes, and review has cleared within the round cap.

### Step 3: #58 as a deletion pass

The previous #58 was "review ownership and record evidence". It is now a simplification pass, with the evidence recorded as part of it.

**3a. Inventory (read-only, parallel).** Split the sweep across up to four workers by area:

- desktop main, preload and the renderer bridge (`desktop/*.cjs`, `desktop/*.ts(x)`)
- Rust storage, transport and Core (`desktop/src/storage.rs`, `desktop/src/transport.rs`, `src/core.rs`, `src/wake*`)
- the CLI and conversations (`desktop/src/conversations/`, `desktop/cli/`)
- deploy and test fixtures (`deploy/`, `tests/`, `desktop/*.test.mjs`, `desktop/native-smoke.py`)

Each worker returns rows for every profile-identity recheck, file or database substitution guard, duplicated input validation, and the tests and doc passages that exist only for those. Known starting points, which are not exhaustive and should be verified:

- the physical profile pin in desktop/profile.cjs and its rechecks in desktop/main.cjs (before dispatch, on receipt, before reads, before recovery file operations)
- the CLI rechecking the profile and bindings immediately before submission
- the shared native lookup rechecking the original profile before returning a selector
- the manual keeper rechecking before each provider request
- per-request profile checks in the storage bridge
- reservation and binding validation repeated in writers after the CLI has already validated
- substitution tests in desktop/pages.test.mjs, tests/wake/list.py and tests/wake/offline.mjs
- R4-1 to R4-3 and the "profile moves or restores" follow-ups in docs/PLAN.md

Row format, as a markdown table:

| ID | Location (file:line) | What it guards | Class | Evidence | Action | Tests and docs affected | Approx. lines |

- Class: S (supported scenario), X (out of scope by the contract), V (validation duplicated behind an entry point).
- Evidence: for S, the supported path that reaches it. For X, why no supported path reaches it, including a check that the launcher drains and locks on that path.
- Action: keep / delete / consolidate into (named entry point).

Merge the rows into one inventory. Save it in artifacts/simplify-58/inventory.md and summarize it on #58.

**3b. Gate: Mathieu approves the inventory.** Post it in this conversation as a summary: counts per class and action, estimated net lines, and any row you are unsure about, listed first with the question you need answered. Then wait for approval. Continue Step 2 or the Step 4 drafts while waiting. Delete nothing before approval.

**3c. Delete and consolidate.** After #61 is merged, dispatch the approved rows to workers grouped by file ownership so that no two workers edit the same file. Remove the code, its tests and its doc passages together. Where a launcher path is found not to drain or lock, fix that path. Run `mise run check`, `mise run test`, `mise run desktop-e2e` and the native smoke modes that touch the changed areas. Review the whole deletion as one change: one full pass plus one focused pass, with the contract in the brief. Merge to local main.

Done when: the approved rows are applied, every in-scope guarantee listed above still passes its tests, review has cleared, and the net lines removed are measured separately for production code, tests and docs.

### Step 4: prune the docs

- docs/PLAN.md "Beta follow-ups": delete every item that concerns only out-of-scope scenarios. Keep scaling and usability items, but do not work on them.
- docs/PLAN.md "Review history": compress it to the lessons that still apply under the contract, a few lines each. Git history keeps the detail.
- docs/ARCHITECTURE.md: replace the per-call profile pin descriptions with the structural guarantee, and keep the "what exists today" table accurate.
- Mark milestone 4 steps 7 and 8 complete, with one line of evidence each.

Done when: `mise run check` passes, including local Markdown links, and the docs describe the system as it now is.

### Step 5: hand back

Stop all development and post the hand-back report (template below). Afterwards, keep only the coordination Mathieu asks for.

## Do not do now

- No new protection mechanisms, no new outcome states, and no profile move, restore or migration tooling.
- No unattended-use verification (logout recovery with a disposable user manager, a failed Pause on close).
- No scaling work: pagination near the 8 MiB caps, idle polling cost, the Codex picker scan, lazy page bodies, undo-history memory, a parallel wake executor or per-worker time budgets.
- Not #62. No journal comparisons of excerpts against forks. No time-based observation, selective memory, silent reviewer or intent guardian.
- No milestone 3 or 5 implementation and no conversation workspace build. Real use will shape these.
- No review of upstream Herdr sheet-side changes unless something breaks.
- No third review round without asking. No findings about external file tampering or hand-crafted input.
- Do not touch the uncommitted files in mockups/ or Mathieu's line in README.md.
- No pushes, live deployment, live data changes, settings changes or compatibility work. Do not add agent co-author trailers to commits.

## When to stop and ask Mathieu

Ask only at these points, with a specific question and your recommendation. Keep working on anything independent while you wait.

- The Step 3b inventory approval.
- A third review round seems necessary.
- A supported path turns out to depend on a guard you planned to delete, and fixing that path is not small.
- Any action would touch live data, the installed release, or files outside the checkout, its worktrees and artifacts/.
- Removing old worktrees (see the hand-back report).

## Operating rules

- Use Rig to create scoped Codex workers in separate worktrees, as before. Save each assignment ID before sending, register `rig wake` for that exact ID, reconcile on every continuation and at least every two minutes while workers are active, read replies before following up, and never blindly resend uncertain work.
- Brief every worker as a peer that starts from zero. Include the contract, the exact scope, the files involved, what to leave alone, the definition of done and the checks to run. Ask for a short report: what changed, commands run with pass or fail, open questions. Do not ask for transcripts.
- Keep dependent edits in one worker, and only run truly independent scopes in parallel. Give no two workers the same file.
- Start each step from the verified tip of local main. Merge locally after review clears.

## Context hygiene (you compact at about 250k tokens)

- The ledger in docs/GOAL.md is your memory. Update it at every transition: dispatch, result, gate, merge, decision. After any compaction or resume, re-read docs/GOAL.md in full and then AGENTS.md, and reconcile against Rig and git before acting. Trust the ledger, Rig and git over your recollection of earlier conversation for IDs, commits and verdicts.
- Do not read large files whole. desktop/pages.test.mjs is 6.4k lines: grep and read ranges, or delegate. Redirect long command output to a file under artifacts/ and read the summary or tail.
- Delegate sweeps and investigations to workers and keep their conclusions, not their file dumps.
- Commit the ledger with each merge so main always shows where things stand.

Ledger format, newest first. Keep it under about 40 lines and fold finished items into one line each:

```
## Ledger
- <YYYY-MM-DD HH:MM> <step> <ticket> <worker request ID> <worktree> <commit> <status> -> <next action>
```

## Hand-back report

When finished, post this in the conversation and save a copy on #13:

1. Outcome in three sentences: what is simpler now, and what is guaranteed.
2. Net lines changed for production code, tests and docs, plus the change in test suite runtime.
3. Kept guarantees, each with the test that proves it.
4. Deleted protections, grouped by class, with the reason in one line each.
5. Anything found and fixed in a supported path (such as a launcher drain gap).
6. Review rounds used for each checkpoint, and any finding closed as out of scope.
7. Stale worktrees: those whose branch is merged into main and that have no uncommitted changes. List them, propose removal, and wait for approval. Do not remove any.
8. What Mathieu should try in his first real morning of use, in five steps or fewer.

## Ledger
- 2026-12-21 09:41 UTC Steps 3c and 4 #58 c431b47a8 main via beta/simplify-58. All 13 worker results and wakes reconciled. Two rounds closed. Before ledger, net -1064 production, -957 tests, -165 docs. Warm test 20.49s and 103 desktop scenarios 182.72s -> Step 5 post hand-back on #13, leave worktrees and stop.
- 2026-12-21 09:35 UTC Step 3c and 4 #58 beta/simplify-58 1fdd1db. Two direct fixes passed five scenarios. Roadmap and map updated. Full checks, installed recovery, CLI, workflow and native modes passed -> measure final suite.
- 2026-12-21 09:33 UTC Step 3c #58 lean58-a2sfH9 R2 beta/simplify-58 21e057e. Six cleared, R3 and R5 follow-on failures reproduced via gated shutdown and Electron discard retry. Native restart and online restore passed with fresh artifacts -> direct checks within cap.
- 2026-12-21 09:25 UTC Step 3c #58 b90acf7b-3aee-4799-8443-37f32dbc8e1e / 260b6163-69f6-4302-be61-8b5ac627259a nodes/58/simplify-rust 2013b939 and fa7b003d. Shared read proof for G03, authorized journal status, recovery before admission -> verified.
- 2026-12-21 09:25 UTC Step 3c #58 c95f40a6-2522-457f-9096-46f1e3cacf60 / 5f790808-edee-4aad-be1c-5bd116ea4ced / d78445cd-0383-4232-826c-43ce31783dc7 nodes/58/simplify-wake fae1ee01, 6ba8ad6d and ab88febb. G03 denial, replay, sync, claim and tray corrections -> verified.
- 2026-12-21 09:21 UTC Step 3c #58 7c277141-6ad1-4f07-b11c-0efeafe08318 / 5806380c-b71d-4046-9e42-c9982a1c382b nodes/58/simplify-desktop 6401265a and 9b2e628. Editor and CLI consolidation, durable chat recovery -> verified.
- 2026-12-21 09:21 UTC Step 3c #58 5a227625-8f9c-4b04-ab02-31d4835fda39 / 088b4bcc-bc05-42b2-817f-b66561469b91 nodes/58/simplify-deploy f880a0a7 and da1eec1. Release and fixture cleanup, durable staging and selection -> verified.
- 2026-12-21 09:18 UTC Step 3c #58 lean58-a2sfH9 R1 beta/simplify-58 f79da96. Four independent reports complete, two regressions and six supported cumulative findings accepted. Reproduced R3, R4 and R5. Herdr time now checked at entry -> focused verification.
- 2026-12-21 08:40 UTC Step 2 #61 5b6abdd main via beta/lean-61, worker IDs in that merge. Retired rig-pages binary, kept shared library. lean61-A0miAa R1-1 resolved in two rounds and direct last-fix check. Verified clean install, concurrent CLI, restart, pending interruption, backup and check -> #58.
- 2026-12-21 08:39 UTC Step 3b #58 main 64a3aba. Mathieu approved all 166 rows in artifacts/simplify-58/inventory.md (1ec6687c), including small reuse of existing caller proof for G03. S 62, X 74, V 30. Estimate 1,796 fewer lines -> dispatch by ownership after #61.
- 2026-12-21 08:32 UTC Step 3a #58 baseline artifacts/readers-verified e1a029b. Warm clean run passed test 21.13s and desktop-e2e 216.37s. Reproduced an earlier test racing tree readiness -> include the wait in the proposal.
- 2026-12-21 08:28 UTC Step 3a #58 4984adbb-d9f5-4048-b576-370eaeea34ff nodes/58/inventory-deploy 64a3aba. T returned 57 rows, clean tree, copied to artifacts/simplify-58/T.md -> reconcile overlaps before approval.
- 2026-12-21 08:25 UTC Step 3a #58 797fe87b-ba1d-49fd-a805-f26c1e31a89a nodes/58/inventory-conversations 64a3aba. C returned 44 rows, clean tree, copied to artifacts/simplify-58/C.md -> reconcile overlaps before approval.
- 2026-12-21 08:23 UTC Step 3a #58 57834858-6692-4463-9a75-2898f0b12508 nodes/58/inventory-storage 64a3aba. R returned 35 rows, clean tree, copied to artifacts/simplify-58/R.md -> reconcile overlaps before approval.
- 2026-12-21 08:23 UTC Step 3a #58 8df22348-10e1-4061-9e97-d7fb04b07c99 nodes/58/inventory-desktop 64a3aba. D returned 28 rows, clean tree, copied to artifacts/simplify-58/D.md -> reconcile overlaps before approval.
- 2026-12-21 08:14 UTC Step 1 #13 main 13e6556 and 64a3aba. Policy checks passed. Verified separate README sentence and unchanged personal diff -> inventory.
- 2026-12-21 08:09 UTC Step 0 #13 #47 #58 #60 #61 main 7faa43b. Brief committed alone and all five ticket pointers verified -> update policy, finish #61 and collect #58 inventory for approval.
- 2026-12-21 08:05 UTC Step 0 #60 0cdef2b1-b15a-45b5-b78a-1f7abb68580a and 63b8a896-cf77-4eca-a6c8-86835a8910fa nodes/60/rig e1a029b. Completed, notices queued, focused verification cleared and merged locally -> no replay.
- 2026-12-21 08:05 UTC Step 0 #68 98c6a50b-ee06-43fb-838b-00741c42b241 nodes/68/launch-recovery 713e7b2. Delayed notice matched turn 01a29775-8c6a-7091-9b42-5ad6eaca27a1. Recovery files match the verified merge -> no replay.
- 2026-12-21 08:05 UTC Step 0 #46 5a9a37ef-8a70-4490-a469-90af58fba9c2 nodes/46/rig 5f59a4b, #50 dc311622-fecb-4273-97cf-dde14e7f373e nodes/50/rig f284fa3 and #56 ce75dc2c-a189-4ddb-8480-6e5c566c2816 nodes/56/rig 48a1f20. Three older pending waits match interrupted turns with empty queues, clean trees and cleared reports -> no active assignments or resend.
