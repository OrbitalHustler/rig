---
name: rig-review
description: Review a Rig design idea, plan, diff, implementation, or accumulated subsystem against the repository engineering guide. Use for design and code reviews or significant implementation checkpoints and cumulative milestone reviews. Skip routine edits and general brainstorming unless review is requested.
---

# Review a Rig change

If you are coordinating a review, follow the [fresh reviewer instructions](../../../AGENTS.md#review-checkpoints) and dispatch this skill to a new agent. If assigned as the reviewer, work read-only and do not spawn another agent. Return findings to the coordinator. Only the implementer edits files or records outcomes.

Read [the engineering guide](../../../docs/ENGINEERING.md) before reviewing. Use [the roadmap](../../../docs/PLAN.md) for scope. Respect the distinction between current rules and future options.

Read the [architecture map](../../../docs/ARCHITECTURE.md) and [review guide](../../../docs/REVIEW.md). Select one mode for the requested scope. In each mode apply the five questions in the review guide in one review. Check whether documented ownership and failure behavior match the evidence. Distinguish deliberate design changes from accidental drift.

Check the [review history](../../../docs/PLAN.md#review-history) for relevant earlier misses. Apply [the feedback procedure](../../../docs/REVIEW.md#detect-what-reviews-miss). Flag recurrence and missing evidence for the coordinator. In cumulative mode, independently sample previously clean work even if the log is empty.

Identify the intended user outcome and the most consequential way it could fail. Choose the relevant pass below. If both a proposal and code exist, check whether the implementation preserves the proposed guarantees.

## Design pass

Trace a normal interaction and one realistic interruption through the proposed components. Identify who owns state, what survives the interruption, and how an isolated test could force that exact sequence and observe the outcome. Flag any step that depends on luck, credentials or manual intervention where a deterministic alternative exists.

Look for a simpler design that preserves the guarantees. Explain the trade-off and suggest a discriminating experiment when evidence is missing. A concrete acceptance test is more useful than a list of future tools.

## Implementation pass

Inspect the requested changes, relevant callers and tests. For working-tree reviews include staged, unstaged and relevant untracked files. Trace the behavior across actual boundaries. Check whether the tests would detect a plausible broken implementation. Run focused checks in isolation when available and report what remains unverified.

Look for rules now expressed in two places, state combinations that permit bugs, or responsibilities that grew together accidentally. Recommend extraction only when you can name the shared rule or independent responsibility and show how the change helps.

## Cumulative pass

Follow the [milestone review procedure](../../../docs/REVIEW.md#review-the-accumulated-system). Compare whole paths across changes, including untouched code. Identify what could be removed or consolidated while preserving current guarantees. Provide a short outcome for the implementer to record. Avoid treating unrelated historical debt as a blocker for the latest diff.

## Report the decision

Lead with findings in order of impact. For each, cite a design step or file and line, explain the failure sequence or maintenance cost, connect it to the relevant guide section and give the smallest useful correction and verification. Use the three priorities in the review guide. Combine symptoms of one cause into one finding. If nothing material surfaced, say so and describe any remaining evidence gap.
