# Reviewing Rig

Ask what the simplest coherent design would be if we knew all of today's requirements at once. Compare that design with the one we have. Preserve established guarantees and account for migration risk before recommending a rewrite.

For a full review, use the [shared analysis questions](ANALYSIS.md) to derive independent invariants before assessing the solution. The [review skill](../.agents/skills/rig-review/SKILL.md) assigns that work to a fresh behavior specialist and the comparison to the coordinator. For corrections, follow the [focused review rules](#when-to-repeat-a-review).

## One review, five questions

Cover these questions across the review team. Each specialist concentrates on the assigned perspective. Carry evidence between questions. Return one prioritized report and combine findings with the same cause.

| Perspective | Question |
| --- | --- |
| Correctness | What happens on success, interruption, retry and recovery? |
| Structure | Who owns each decision, resource and transition? |
| Simplification | What existing mechanism could this change replace or delete? |
| Verification | Which plausible defect would the tests catch or miss? |
| Maintainability | Where would the next similar change have to be made? |

If an early finding invalidates the entire proposal, explain that decision first. Skip work that depends on the discarded premise. Otherwise finish the review even if correctness issues surface.

## Failure modes to look for

Use these as leads. A pattern alone does not establish a defect. Trace the actual cost or failure and compare a simpler alternative.

### When features accumulate

Look for changes that were convenient individually but expensive together.

| Pattern | Evidence to seek | Review question |
| --- | --- | --- |
| Local optimization | Each new feature stretches an older abstraction | Does its original responsibility still make sense? |
| Additive development | More flags or an options bag with contradictory settings | Which old paths can disappear? |
| Premature abstraction | Factories, registries or traits for hypothetical variation | Would a function, enum or configuration record suffice? |
| Semantic duplication | UI, server and cleanup code decide eligibility differently | Where should the rule live and who needs its result? |
| State proliferation | Derived values stored twice or flags requiring synchronization | Which states can be derived or made impossible? |
| Patch accumulation | Repeated special cases around the same bug | Which missing invariant would prevent the whole class? |

### When failures become invisible

Follow an operation until its work finishes and its resources are released.

| Pattern | Evidence to seek | Review question |
| --- | --- | --- |
| Defensive fallbacks | A failed transcript read becomes an empty history | Can the caller distinguish failure from valid emptiness? |
| Rust ownership shortcuts | Clones, shared locks, nested options or untyped JSON across layers | Who needs ownership and where should data become typed? |
| Unstructured concurrency | Detached tasks, unbounded queues or subscriptions surviving reconnect | Who cancels, waits, handles overload and observes errors? |
| Architectural drift | Browser or storage quietly takes over server decisions | Was the ownership change intentional and verified? |

Trace an operation beyond the point where the caller considers it finished. What work can still run, what can it change and who releases its resources? Look for discarded errors, lock guards held across waits, unchecked panics and retries of operations with side effects.

### When confidence becomes misleading

Review tests, dependencies and documentation as carefully as production code.

| Pattern | Evidence to seek | Review question |
| --- | --- | --- |
| False confidence | Tests mirror algorithms or check only mock calls | What broken behavior could still pass? |
| Weakened checks | Relaxed assertions, retries, skips, snapshot churn or lint exemptions | Which requirement changed and what still protects it? |
| Dependency creep | Competing libraries or bespoke utilities | What existing facility already covers the need? |
| Documentation inflation | Stale parallel descriptions or comments restating code | Which source owns the decision and why? |
| Inconsistent conventions | Competing names, error types or state management patterns | Are the concepts actually different? |

## Review the accumulated system

At milestone close, compare the current subsystem with the last reviewed milestone. For the first review, use the original guarantees and the current tree. Inspect representative paths beyond the latest diff. Use history where available to see what repeatedly changes together.

Look for independent features that keep touching unrelated files, parameters threaded through layers, scattered conditionals, tests that require elaborate setup or repeated edits after refactors, and modules whose dependencies make their purpose hard to name. File length and churn help locate questions. They cannot establish the answer.

For example, a shop might calculate discounts separately in the catalog, basket and checkout. Follow a single purchase through all three. If the prices diverge, determine which differences are intentional and which rules need one owner.

Report the highest-impact patterns with evidence across changes. Distinguish current defects from optional redesigns. Record the reviewed scope, baseline, outcome and any accepted follow-up in the [roadmap](PLAN.md) when closing a milestone. Standalone reviews produce only [review reports](../.agents/skills/rig-review/references/reports.md).

## Detect what reviews miss

Look for evidence beyond previous review reports. A bug discovered after a clean review, a recurring workaround, a flaky test that passed on retry or a measurable regression can expose a gap. An empty log by itself says little about quality.

1. On the first material miss, the implementer records the affected guarantee, evidence, which check missed it and why, and a corrective action in the [review history](PLAN.md#review-history). Mark uncertain causes as hypotheses.
2. After independent analysis, the coordinator checks relevant entries for the same mechanism across different symptoms. The developer groups recurrences and competing owners by cause on the ticket for the next cumulative review. Link the incidents and checks to revisit. Address current blockers immediately. A recurrence alone does not start another review.
3. Prefer a change that prevents recurrence through ownership or types, then a reproducible test or mechanical check. Adjust the review questions when the gap genuinely needs judgment.
4. At cumulative review, sample a previously clean path and inspect recent fixes, retries, weakened assertions and benchmark changes independently of the log. Verify earlier remedies by showing the old failure is detected and the fix passes, or explain the evidence still needed. Keep unverified items open.

For example, a monthly report might omit the last day of a period. If a later export also drops records at midnight, check whether both rely on the same date boundary before treating them as separate issues.

## Decide what must change

On every pass, identify the action or operating condition, what has to happen next and what the user could lose. Check each prerequisite against the current beta's supported workflows and trust boundaries. A realistic crash, interruption or access violation still counts even if rare. Include states that Rig itself can create.

Support a blocker with a reproduction or a precise path through current callers to the consequence. Label static evidence clearly. If the only path requires unsupported external manipulation, record the limit and the trigger for revisiting it. Reopen it immediately if a supported path emerges. Preserve existing protections and required checks.

- **Blocker**. Resolve reachable failures of current guarantees, data loss risks, unsafe behavior and unexplained weakening of required checks before declaring the affected work ready.
- **Required improvement**. Correct a concrete design regression introduced by this change, such as competing owners of a rule. Show the maintenance cost and the smallest correction.
- **Suggestion**. Explain the trade-off for optional improvements or wider redesigns. Keep them out of the current scope unless requested.

A clean review is valid. State what was verified and any important gaps.

## When to repeat a review

The developer tracks the original baseline, reviewed snapshots, completed stage and open findings for each checkpoint. Start each pass with a fresh independent coordinator. A clean pass ends the checkpoint. Suggestions alone never require another pass. A review-only request ends with the report.

1. **Full review.** Cover the entire proposal or change with multiple specialists. Fix supported blockers and required improvements together and rerun the affected checks.
2. **Focused verification.** Compare the corrected snapshot with the reviewed one. Verify each correction and look for regressions it could cause, following callers through the observable result. Bring in a specialist only for a specific gap. Close resolved findings. Keep unresolved corrections open.
3. **Further corrections.** From the focused verdict onward, only a demonstrable violation of a current user-facing guarantee, risk of data loss or genuinely unsafe behavior such as unauthorized access can hold delivery. Apply the [same evidence standard](#decide-what-must-change). Check any necessary fix and its regressions independently within that scope.

Record decisions and evidence in the resolution. Put other supported findings on a new or existing Rig ticket with impact, verification and a link from the resolution. Group duplicates. Explain rejected findings. If the same guarantee keeps failing, reconsider its owner before another patch. Use cumulative reviews for deeper investigation across changes.

Keep required tests and independent coverage intact. An interrupted attempt gets a new directory and resumes the same stage. A new feature or material change of contract or ownership gets full review of that new scope. Ordinary corrections stay focused. Preserve the stage, snapshots and outstanding items on handoff.
