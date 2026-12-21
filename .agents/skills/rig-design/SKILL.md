---
name: rig-design
description: Develop a concrete Rig proposal before coding a feature, significant change or nontrivial fix. Use for explicit design requests and repository design checkpoints. Skip routine edits, exploratory brainstorming and independent review assignments.
---

# Design a Rig change

The implementing agent owns this investigation. Follow the [development instructions](../../../AGENTS.md) and [engineering guide](../../../docs/ENGINEERING.md). Scale depth to risk. A small change can fit in a few sentences.

## Establish the problem before choosing a mechanism

1. State the user outcome, scope and constraints. Separate evidence from assumptions. For bugs, reproduce the failure end to end first and preserve the failing sequence.
2. Read the entire [shared analysis guide](../../../docs/ANALYSIS.md). Derive the guarantees from the outcome before choosing a fix. For each material guarantee write a normal example and a counterexample with an observable result.
3. Trace the current behavior through actual owners, callers, effects and tests. Look for existing rules or utilities to reuse, conflicting owners and obsolete workarounds. Identify which operation can violate each guarantee and where it can be enforced.

## Choose and verify a proposal

Compare the smallest local change against a simpler representation or boundary change when plausible. Try to defeat both with the same scenarios. Weigh correctness, failure behavior and maintainability. If evidence would decide between them, specify or run a safe, isolated experiment. State any decision that still requires the user.

Produce a neutral proposal containing the change, affected boundaries, assumptions and unresolved choices. For each material invariant, pair the enforcing owner and mechanism with the counterexample and a deterministic acceptance check. Describe what can be removed and how existing behavior is preserved. Distinguish proposed checks from observed evidence.

## Hand off

For design-only requests, return the proposal and stop unless review was requested. For a [design checkpoint](../../../AGENTS.md#review-checkpoints), use the [report protocol](../rig-review/references/reports.md) to reserve the round once. Write its `design.md` before dispatching [Rig Review](../rig-review/SKILL.md). Keep alternatives and advocacy out of the independent briefing. Respect no-write requests.

Follow the [round policy](../../../docs/REVIEW.md#when-to-repeat-a-review) to resolve findings before coding. Preserve revised proposals for focused verification under the same scope. Carry the accepted guarantees into tests and give the implementation coordinator the accepted proposal's location for comparison after independent analysis.
