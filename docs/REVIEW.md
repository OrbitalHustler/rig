# Reviewing Rig

Use these questions as needed. Focus on the requested scope and [supported behavior](ENGINEERING.md#supported-use-contract).

## One review, five questions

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

## Decide what must change

Show a reproduction or trace a supported action through the code to a user-visible failure. Distinguish observed failures from untested possibilities. Report suggestions separately. For corrections, check the fix and its effects on callers.

## Detect what reviews miss

When a defect escapes a check, identify why it passed. Prefer a change that prevents the failure or a test that reproduces it. The [review history](PLAN.md#review-history) can help identify recurring problems.
