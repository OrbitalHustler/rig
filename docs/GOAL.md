# Finish Rig Core with safe recovery

Coordinate the work from Rig development #13. Finish the migration and the small refactoring checkpoint. The first user-visible test is a page saved while Core quits. A confirmed edit survives reopening. An uncertain edit stays recoverable without duplicating work.

## Resume safely

1. Read AGENTS.md and its required context. Read the current order on #13 and #47 in the active profile, then the relevant tickets. Use the installed Rig tools and respect `RIG_PROFILE_DIR` (default `~/.local/share/rig`). The checkout is separate from the live profile. Use live data only for authorized project coordination. Keep the coordinator running.
2. Reconcile exact request IDs against worker status, queue, history, registered wakes, Git and review reports. Delayed notices are common. #56 finished at `48a1f20` and #59 at `96bcf80`. Neither needs redispatch for that work. Start at the first unverified step. Preserve user edits, including README and mockups.
3. Inspect `git worktree list`, status, staged and unstaged diffs. At handoff, `artifacts/core-batch` holds **32 staged files over 5daade8**. Branching from HEAD alone loses them. Preserve this checkout. Verify the following from its root before using the snapshot.

```sh
git status --short
git diff
git diff --cached --stat
git diff --cached --binary HEAD | sha256sum
git diff --cached 7819742 | sha256sum
```

The staged patch over HEAD hashes to `4574f629f237a7a3e69ac21a001f2b64a2751fc25f65fbadd7c6fcbcb6dcf59b`. A local copy is at `artifacts/journal-pilot/core-batch-5daade8.patch` in the main checkout. Verify its hash and apply with `git apply --index` in a clean dedicated worktree at 5daade8. Confirm the full diff against 7819742 hashes to `a4c0c43235b1872cf4d2a83f23afd6401541bc156bca35a54dad912179397f92`. If the live snapshot differs, reconcile newer work before proceeding. Never reset it. If a later ticket already superseded this snapshot, continue from the verified successor.

## Delivery order

1. **#63 Define the contract.** Reproduce the shutdown failure first. Map the visible result, evidence and permitted recovery at each boundary for a read, a save and a provider action. Get independent design review before implementation.
2. **#64 Authenticate one exchange.** Share the Rust transport for page storage and listing. Bind a verified owner to one socket and one request. Validate bounded, complete, matching replies against that identity and recheck the physical profile. Preserve permission checks and locked offline access.
3. **#65 Make outcomes explicit.** Separate proven non-dispatch, definite rejection, success and unknown outcome. Bound safe routing before dispatch. Never repeat an uncertain effect on a timeout. Separate the provider action from saving its receipt.
4. **#66 Prove recovery.** Add tests with each change, then finish deterministic interruption coverage through restart. Contrast complete replies after sender exit with missing, truncated and mismatched replies. Check superseded edits, cross-profile isolation, effect counts, pending opens across quit and a fresh launch.
5. **#67 Audit reconciliation.** Trace durable evidence for page operations, launches, attachments, messages, delegation, waits, generation and publication. Reuse existing identities. Leave unverifiable effects visibly unresolved. Fix concrete gaps at their owners.
6. **#68 Integrate and verify.** Include #52 and #54 through #57. Adapt only `5ea6ae6..96bcf80` from #59 once. Repeat the interruption matrix on the combined tree. Include repeated terminal restart, CLI and desktop concurrency, permissions, tray, journal, wake and isolated install. Verify the actual merge candidate against current main before landing it.
7. **#60, then #61.** Move remaining direct storage callers, document necessary local access, then retire the standalone `rig-pages` executable. Verify a fresh installation and recovery with one Core per profile.
8. **#58 Refactoring checkpoint.** Review ownership and invariants across the integrated result. Implement only low-risk improvements with concrete evidence. Record the cumulative outcome, then hand back for conversation workspace work. Leave #62 for later.

## Review and execution

The combined checkpoint paused after three rounds requiring changes. Mathieu approved reassessing the lifecycle and continuing on this course. The checkpoint remains open. Read `artifacts/core-batch/.rig/reviews/session/round-3/verdict.md` as developer context. C1 reproduced in `artifacts/probe-complete.py` inside that worktree. A committed save appeared to fail after normal exit. C2 is a test ordering risk found by inspection. Await the editable title before locking the writer and release it on every exit path. Recheck the earlier drain, queued save and delayed launch probes too.

Use Rig to create scoped Codex workers on the relevant tickets in separate worktrees. Keep dependent edits together and parallelize only independent scopes. Require rig-design and fresh independent rig-review checkpoints per AGENTS.md. Save each assignment ID before sending. Register `rig wake` for that exact ID. Reconcile on every continuation and at least every two minutes while workers are active. Read replies before following up. Never resend uncertain work blindly.

Verify independently with isolated profiles and simulated providers. Run the full local check and affected end-to-end suites. Preserve prior review evidence and numbering. Round 4 covers the entire revised #68 integration against 7819742, including adjacent callers and #59. Include cumulative checks for overlapping ownership in that review. For corrections, use [focused verification and the delivery threshold](REVIEW.md#when-to-repeat-a-review). Group deeper systemic questions for #58 after #60 and #61.

Record evidence and gaps on #13 and the affected tickets. Merge reviewed work locally, preserving both sides of roadmap edits. No pushes, live deployment, personal data migration, settings changes or legacy compatibility work.

Finish only after integrated verification, cumulative review and the #58 assessment. If blocked, document the exact decision or missing evidence, continue independent work and leave a resumable handoff. Report what is verified, what is merged and what remains undeployed.
