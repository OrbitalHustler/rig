# Reviewing Rig

Ask what the simplest coherent design would be if we knew all of today's requirements at once. Compare that design with the one we have. Preserve established guarantees and account for migration risk before recommending a rewrite.

Use the [shared analysis questions](ANALYSIS.md) to derive independent invariants before assessing the solution. The [review skill](../.agents/skills/rig-review/SKILL.md) assigns that work to a fresh behavior specialist and the comparison to the coordinator.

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

For Rig, trace an old agent's final event after its replacement starts. Check whether stale work can mutate the new session. Check cleanup when a process dies while awaiting permission. Look for discarded errors, lock guards held across waits, unchecked panics and retries of operations with side effects.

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

For example, switching chats, refreshing the browser and reconnecting a remote host might each introduce a separate subscription path. Trace all three together. If one reconnect creates duplicate listeners, identify a single owner and verify that repeated reconnects still deliver each event once.

Report the highest-impact patterns with evidence across changes. Distinguish current defects from optional redesigns. Record the reviewed scope, baseline, outcome and any accepted follow-up in the [roadmap](PLAN.md) when closing a milestone. Standalone reviews produce only [review reports](../.agents/skills/rig-review/references/reports.md).

## Detect what reviews miss

Look for evidence beyond previous review reports. A bug discovered after a clean review, a recurring workaround, a flaky test that passed on retry or a measurable regression can expose a gap. An empty log by itself says little about quality.

1. On the first material miss, the implementer records the affected guarantee, evidence, which check missed it and why, and a corrective action in the [review history](PLAN.md#review-history). Mark uncertain causes as hypotheses.
2. After independent findings are in, the coordinator checks relevant entries against the current proposal or code. Search for the same mechanism across different symptoms. Reviewers only flag evidence. The implementer identifies each new recurrence by its incident or failing change and records it as pending before dispatching one focused cumulative review. Repeated reports of the same incident reuse that entry. A cumulative review covering the incident satisfies the checkpoint itself. Record its outcome against that incident. Only a distinct later recurrence opens another checkpoint.
3. Prefer a change that prevents recurrence through ownership or types, then a reproducible test or mechanical check. Adjust the review questions when the gap genuinely needs judgment.
4. At cumulative review, sample a previously clean path and inspect recent fixes, retries, weakened assertions and benchmark changes independently of the log. Verify earlier remedies by showing the old failure is detected and the fix passes, or explain the evidence still needed. Keep unverified items open.

For example, if refresh creates duplicate messages after a clean review, record the missing subscription check immediately. A later report of duplicate permission dialogs on reconnect should prompt a comparison of both subscription paths, even if the symptoms have different names.

## Decide what must change

Use the consequence to set priority. Give the implementer enough evidence to reproduce or challenge the conclusion.

- **Blocker**. Resolve broken guarantees, unsafe lifetimes, hidden failures and unexplained weakening of checks before declaring the affected work ready.
- **Required improvement**. Correct a concrete design regression introduced by this change, such as competing owners of a rule. Show the maintenance cost and the smallest correction.
- **Suggestion**. Explain the trade-off for optional improvements or wider redesigns. Keep them out of the current scope unless requested.

A clean review is valid. State what was verified and any important gaps.

## When to repeat a review

The developer tracks the round number and scope per checkpoint. Assess findings against evidence and explain any rejected material finding. Suggestions alone never force another round. A review-only request ends with the report.

During implementation, fix supported blockers and required improvements and rerun relevant checks. A round with either requires a new independent review of the entire updated change. Repeat for material changes even if the previous round was clean. Keep the original baseline and leave prior verdicts out of the new briefing.

After three rounds requiring changes, pause automatic iteration. Report recurring causes, disagreements and remaining evidence gaps to the user before continuing. The checkpoint stays open. If handing off mid-cycle, preserve the count, baseline and unresolved work in the handoff.
