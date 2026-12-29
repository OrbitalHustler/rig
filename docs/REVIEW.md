# Reviewing Rig

Apply the [supported-use contract](../AGENTS.md#supported-use-contract) and [blocking bar](../AGENTS.md#blocking-bar-and-review-policy) to every review.

Choose coverage using the [review levels](../AGENTS.md#review-checkpoints). A [single reviewer](../.agents/skills/rig-review/SKILL.md#single-reviewer) covers the five questions directly. For a team review, use the [shared analysis questions](ANALYSIS.md) to derive independent invariants before assessing the solution. The [review skill](../.agents/skills/rig-review/SKILL.md) assigns that work to a fresh behavior specialist and the comparison to the coordinator. For corrections, follow the [focused review rules](#when-to-repeat-a-review).

## One review, five questions

When using a team, divide these questions among the specialists. Carry evidence between questions. Return one prioritized report and combine findings with the same cause.

| Perspective | Question |
| --- | --- |
| Correctness | For a supported action, what happens on success, interruption, retry and recovery? |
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

Removing an out-of-scope protection together with its tests is intended and is not a weakened check. Verify the remaining supported guarantees.

| Pattern | Evidence to seek | Review question |
| --- | --- | --- |
| False confidence | Tests mirror algorithms or check only mock calls | What broken behavior could still pass? |
| Weakened checks | Relaxed assertions, retries, skips, snapshot churn or lint exemptions | Which requirement changed and what still protects it? |
| Dependency creep | Competing libraries or bespoke utilities | What existing facility already covers the need? |
| Documentation inflation | Stale parallel descriptions or comments restating code | Which source owns the decision and why? |
| Inconsistent conventions | Competing names, error types or state management patterns | Are the concepts actually different? |

## Review the accumulated system

At milestone close, compare with the previous milestone and sample paths beyond the diff. Trace repeated edits, scattered rules, elaborate fixtures and state with competing owners. Distinguish supported defects from optional redesigns. Record scope, baseline, evidence and outcome in the [roadmap](PLAN.md). Standalone reviews end at [reports](../.agents/skills/rig-review/references/reports.md).

## Detect what reviews miss

Look for evidence beyond previous review reports. A bug discovered after a clean review, a recurring workaround, a flaky test that passed on retry or a measurable regression can expose a gap. An empty log by itself says little about quality.

1. On the first material miss, the implementer records the affected guarantee, evidence, which check missed it and why, and a corrective action in the [review history](PLAN.md#review-history). Mark uncertain causes as hypotheses.
2. After independent analysis, the reviewer or coordinator checks relevant entries for the same mechanism across different symptoms. The developer groups recurrences and competing owners by cause on the ticket for the next cumulative review. Link the incidents and checks to revisit. Address current blockers immediately. A recurrence alone does not start another review.
3. Prefer a change that prevents recurrence through ownership or types, then a reproducible test or mechanical check. Adjust the review questions when the gap genuinely needs judgment.
4. At cumulative review, sample a previously clean path and inspect recent fixes, retries, weakened assertions and benchmark changes independently of the log. Verify earlier remedies by showing the old failure is detected and the fix passes, or explain the evidence still needed. Keep unverified items open.

## Decide what must change

Apply the [blocking bar](../AGENTS.md#blocking-bar-and-review-policy) first. Close any finding that requires an excluded precondition as out of scope. Record nothing for it.

- **Blocker**. Show a reproduction or trace a supported action through current callers to a user-visible consequence. Distinguish observations from static evidence. Include rare failures within the contract.
- **Suggestion**. Explain the concrete benefit and smallest change. Design preferences and potential maintenance costs alone cannot hold delivery.

Report scope, evidence and gaps. A clean verdict is valid.

## When to repeat a review

At independent checkpoints preserve the baseline, target and open IDs. Each pass starts fresh at the [required level](../AGENTS.md#review-checkpoints). A clean pass ends the checkpoint. Suggestions never trigger a round.

1. **Initial review.** Cover the entire proposal or change with the assigned reviewer or team. Correct supported blockers together and rerun affected checks.
2. **Focused verification.** Compare the correction delta with the reviewed snapshot. Verify the fixes and their effects on callers. In a team review, use a specialist only to fill a specific gap.

Cap each checkpoint at two rounds. If focused verification exposes a supported blocker, fix it and verify that fix alone. Ask Mathieu before starting any third round. Do not reset the count for ordinary corrections or interrupted work.

Keep independent coverage intact. Preserve incomplete reports and resume only missing work. Record decisions and evidence for supported findings in the resolution. A standalone review ends with its verdict.
