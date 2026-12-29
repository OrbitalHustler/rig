---
name: rig-design
description: Develop a Rig proposal for critical changes or explicit design requests. Optional for functional changes. Skip visual edits, exploratory brainstorming and independent reviews.
---

# Design a Rig change

Include the [contract and blocking bar](../../../AGENTS.md#supported-use-contract) verbatim in every brief. State that removing an out-of-scope protection with its tests is intended and is not a weakened check. Follow the [engineering guide](../../../docs/ENGINEERING.md).

Follow the [review levels](../../../AGENTS.md#review-checkpoints). For functional work, a short design in the work note is sufficient when helpful. Proceed to the [preview](../../../docs/ENGINEERING.md#preview-first) without an independent design checkpoint. Use the proposal process below for critical changes and requested design work.

## Establish the problem before choosing a mechanism

1. State the user outcome, scope and constraints. Separate evidence from assumptions. For bugs, reproduce the failure end to end first and preserve the failing sequence.
2. Read the entire [shared analysis guide](../../../docs/ANALYSIS.md). Derive the guarantees from the outcome before choosing a fix. For each material guarantee write a normal example and a counterexample with an observable result.
3. Trace the current behavior through actual owners, callers, effects and tests. Look for existing rules or utilities to reuse, conflicting owners and obsolete workarounds. Identify which operation can violate each guarantee and where it can be enforced.

## Choose and verify a proposal

Compare the smallest fix with a simpler representation or boundary. Challenge both with the same supported cases. Resolve uncertainty with an isolated experiment or name the decision needed.

Produce a neutral proposal containing the change, affected boundaries, assumptions and unresolved choices. For each material invariant, pair the enforcing owner and mechanism with the counterexample and a deterministic acceptance check. Describe what can be removed and how existing behavior is preserved. Distinguish proposed checks from observed evidence.

## Hand off

Stop after design-only requests unless review was requested. For a critical design checkpoint or an explicitly requested proposal review, [reserve the round](../rig-review/references/reports.md), write its neutral `design.md` and dispatch [Rig Review](../rig-review/SKILL.md). Respect no-write requests.

Follow the [round policy](../../../docs/REVIEW.md#when-to-repeat-a-review) to resolve findings before coding. Preserve revised proposals for focused verification under the same scope. Carry the accepted guarantees into tests and give the implementation coordinator the accepted proposal's location for comparison after independent analysis.
