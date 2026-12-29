---
name: rig-review
description: Coordinate or perform independent design, implementation and cumulative reviews for Rig. Use at repository checkpoints and for explicit review requests.
---

# Rig review

Include the [contract and blocking bar](../../../AGENTS.md#supported-use-contract) verbatim in every brief. State that removing an out-of-scope protection with its tests is intended and is not a weakened check. This applies to developers, coordinators and specialists. Write only assigned [reports](references/reports.md). Respect no-write requests. Use disposable test data and isolated outputs. Keep live providers off unless authorized.

## Developer

Follow the [review levels](../../../AGENTS.md#review-checkpoints). Visual changes need only a self-check unless an independent review is requested. For independent work, [reserve the round](references/reports.md) once or reuse the one reserved by [Rig Design](../rig-design/SKILL.md). Send the absolute round path and target to a fresh coordinator for critical and cumulative reviews, or one fresh reviewer otherwise. Honor explicit review scope. Record the resolution for development checkpoints. Return standalone verdicts directly.

## Single reviewer

Work independently without dispatching specialists. Before reading tests, derive a normal case and a plausible failure from the user request. Inspect the complete change and its callers, apply the [five questions](../../../docs/REVIEW.md#one-review-five-questions) and verify the interaction and tests against those cases. If the change crosses an unreviewed critical boundary, report the gap to the developer before granting clearance. For corrections, verify only the supplied delta and affected behavior under the [round cap](../../../docs/REVIEW.md#when-to-repeat-a-review). [Deliver the verdict](#deliver-the-verdict) directly and stop here.

## Coordinator

Check the [round cap](../../../docs/REVIEW.md#when-to-repeat-a-review) before dispatch. Ask Mathieu before a third round.

### Focused verification

Verify named corrections and regressions in the exact delta, including affected callers and tests. Request specialists only to fill specific gaps. Apply the same blocking bar and proceed to [the verdict](#deliver-the-verdict).

### Full review

Establish the requirements and baseline. For a working tree include staged, unstaged and relevant untracked files. For a commit range inspect the exact revisions. Read the [vision](../../../docs/VISION.md), [engineering guide](../../../docs/ENGINEERING.md), relevant architecture and changed production paths. Map affected boundaries and risks. Keep the common context factual. Defer test assertions, review history and prior verdicts until independent scenarios are formed. If the change includes review records, exclude them from pre-fork reads.

### Choose reviewers

For a full pass, assign a fresh [behavior specialist](perspectives.md) and at least one technical specialist. For design, cover structure and failure scenarios. For significant implementations and bug fixes, require a dedicated [architecture and refactoring investigation](references/architecture.md) with evidence. Usually assign a separate verification specialist for significant code. Separate lifecycle or another high-risk boundary when useful. For cumulative review sample untouched paths across the milestone. Report why the selected scope fits.

### Dispatch independently

Start the behavior specialist with fresh context (`fork_turns="none"`), with the contract, blocking bar, original observable requirements, [shared analysis questions](../../../docs/ANALYSIS.md), safe launch instructions and assigned role and path. Withhold the proposal, implementation details, developer invariants, tests and prior reviews. Require a written independent challenge before solution inspection.

Fork technical specialists with shared history (`fork_turns="all"`) before collecting findings. Give each specialist a unique absolute report path, role and evidence expected. If findings already arrived or capacity forces later waves, start remaining specialists fresh with a neutral brief. If nesting is unavailable, return the assignments to the developer for fresh sibling dispatch and send their results back for consolidation. Report missing or interrupted coverage as pending.

### Challenge the solution

After specialists confirm completion, verify their reports. Compare the independent guarantees and counterexamples against the current proposal for design, or actual enforcement and tests for implementation and cumulative reviews. Consult the accepted design if available. Identify missing guarantees even when a mechanism works as specified.

Inspect tests, [review history](../../../docs/PLAN.md#review-history) and the [review guide](../../../docs/REVIEW.md). Apply its five questions and feedback procedure. For a blind trial disclose prior evidence only after independent reports. Check material findings against sources. Combine common causes, retain independent attribution, and explain disagreements.

### Deliver the verdict

Write `verdict.md` and return its path, stage, target, coverage and gaps. For each [supported blocker](../../../docs/REVIEW.md#decide-what-must-change) include a reproduction or precise trace, user consequence, smallest correction and verification. Keep suggestions separate. Omit excluded cases. Missing required evidence leaves coverage pending.

## Specialist

Apply the assigned [perspective](perspectives.md). Send the coordinator the report path, evidence and limits. Do not initiate a checkpoint.
