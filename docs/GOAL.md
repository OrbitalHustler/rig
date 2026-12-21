# Finish Rig Core with safe recovery

Coordinate the work from Rig development #13. Finish the migration and the small refactoring checkpoint. The first user-visible test is a page saved while Core quits. A confirmed edit survives reopening. An uncertain edit stays recoverable without duplicating work.

## Resume safely

1. Read AGENTS.md and its required context. Read the current order on #13 and #47 in the active profile, then the relevant tickets. Use the installed Rig tools and respect `RIG_PROFILE_DIR` (default `~/.local/share/rig`). The checkout is separate from the live profile. Use live data only for authorized project coordination. Keep the coordinator running.
2. Reconcile exact request IDs against worker status, queue, history, registered wakes, Git and review reports. Delayed notices are common. #56 finished at `48a1f20` and #59 at `96bcf80`. Neither needs redispatch for that work. Start at the first unverified step. Preserve user edits, including README and mockups.
3. Inspect `git worktree list`, status, staged and unstaged diffs. The reviewed #68 candidate in `artifacts/core-ready` supersedes the preserved 32-file snapshot in `artifacts/core-batch`. Round 4 reviewed the staged tree `f2c778f3d1f815b87f08fbadcb83dd85980478fb` with parents d98e53e and 48a1f20. Branching from HEAD alone loses the staged work. Verify from the candidate root.

```sh
git status --short
git diff
git diff --cached --stat
git diff --cached --binary 7819742 | sha256sum
```

The round 4 diff hashes to `8ff3e985790b0eae88ecb77e02bf715006354a48338db702a8bb039bf27c6c65`. Reconcile newer work against that tree. Never reset a candidate. If a later ticket supersedes it, continue from the verified successor.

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

The full #68 integration and ownership review against 7819742 is complete. See `artifacts/core-ready/.rig/reviews/session/round-4/verdict.md`. The two remaining investigations concern supported use. Reproduce each in isolation before changing code.

1. **R4-4.** Preserve a confirmed provider result when saving the link or refreshing the list fails. Verify honest status, the known session ID and one launch on replay.
2. **R4-5.** Check managed startup after an interrupted SQLite write leaves a rollback journal. Verify that the last committed data reopens and that invalid profiles and schemas are still refused.

Track R4-1 through R4-3 together under [profile migration](PLAN.md#beta-follow-ups). They require external replacement of a profile or database. Keep the existing isolation checks. Reopen if supported use can cause the same failure.

Use Rig to create scoped Codex workers on the relevant tickets in separate worktrees. Keep dependent edits together and parallelize only independent scopes. Require rig-design and fresh independent rig-review checkpoints per AGENTS.md. Save each assignment ID before sending. Register `rig wake` for that exact ID. Reconcile on every continuation and at least every two minutes while workers are active. Read replies before following up. Never resend uncertain work blindly.

Verify independently with isolated profiles and simulated providers. Run the full local check and affected end-to-end suites. Preserve prior review evidence and numbering. Use [focused verification](REVIEW.md#when-to-repeat-a-review) of the corrections and their regressions against the round 4 snapshot before merging. Group deeper systemic questions for #58 after #60 and #61.

Record evidence and gaps on #13 and the affected tickets. Merge reviewed work locally, preserving both sides of roadmap edits. No pushes, live deployment, personal data migration, settings changes or legacy compatibility work.

Finish only after integrated verification, cumulative review and the #58 assessment. If blocked, document the exact decision or missing evidence, continue independent work and leave a resumable handoff. Report what is verified, what is merged and what remains undeployed.
