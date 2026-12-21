---
name: rig-review
description: Coordinate or perform independent design, implementation and cumulative reviews for Rig. Use at repository checkpoints and for explicit review requests.
---

# Rig review

Follow your assigned role. Read the [report protocol](references/reports.md). Reviewers may persist only their assigned reports. Preserve explicit no-write requests. Use disposable test data and separate output directories. Leave live providers off unless explicitly authorized.

## Developer

Use the scope and round reserved by [Rig Design](../rig-design/SKILL.md), or reserve them once following the report protocol. For standalone design reviews use the supplied proposal directly. Pass the absolute round path and target to the coordinator, or use messages only in no-write mode. Use the [checkpoint instructions](../../../AGENTS.md#review-checkpoints) to dispatch one fresh coordinator. For a standalone review, relay the verdict and its location. For development checkpoints including design, record the resolution and follow the [round policy](../../../docs/REVIEW.md#when-to-repeat-a-review).

## Coordinator

Read the [round policy](../../../docs/REVIEW.md#when-to-repeat-a-review) and confirm which stage is due. Directory numbers also count interrupted attempts.

### Focused verification

After a full pass, check the supplied finding IDs, expected outcomes and exact changes since the reviewed snapshot. Inspect the revised proposal or code, tests and affected callers. Check for missed corrections and regressions through the user-visible result. If the delta includes genuinely new scope, identify it for separate review. Request a specialist only for a specific coverage gap. Apply the delivery threshold to every remaining finding, including new ones. Go directly to [the verdict](#deliver-the-verdict).

### Full review

Establish the requirements and baseline. For a working tree include staged, unstaged and relevant untracked files. For a commit range inspect the exact revisions. Read the [vision](../../../docs/VISION.md), [engineering guide](../../../docs/ENGINEERING.md), relevant architecture and changed production paths. Map affected boundaries and risks. Keep the common context factual. Defer test assertions, review history and prior verdicts until independent scenarios are formed. If the change includes review records, exclude them from pre-fork reads.

### Choose reviewers

For a full pass, assign a fresh [behavior specialist](perspectives.md) and at least one technical specialist. For design, cover structure and failure scenarios. For significant implementations and bug fixes, require a dedicated [architecture and refactoring investigation](references/architecture.md) with evidence. Usually assign a separate verification specialist for significant code. Separate lifecycle or another high-risk boundary when useful. For cumulative review sample untouched paths across the milestone. Report why the selected scope fits.

### Dispatch independently

Start the behavior specialist with fresh context (`fork_turns="none"`), with only the original observable requirements, [shared analysis questions](../../../docs/ANALYSIS.md), safe launch instructions and assigned role and path. Withhold the proposal, implementation details, developer invariants, tests and prior reviews. Require a written independent challenge before solution inspection.

Fork technical specialists with shared history (`fork_turns="all"`) before collecting findings. Give each specialist a unique absolute report path, role and evidence expected. If findings already arrived or capacity forces later waves, start remaining specialists fresh with a neutral brief. If nesting is unavailable, return the assignments to the developer for fresh sibling dispatch and send their results back for consolidation. Report missing or interrupted coverage as pending.

### Challenge the solution

After specialists confirm completion, verify their reports. Compare the independent guarantees and counterexamples against the current proposal for design, or actual enforcement and tests for implementation and cumulative reviews. Consult the accepted design if available. Identify missing guarantees even when a mechanism works as specified.

Inspect tests, [review history](../../../docs/PLAN.md#review-history) and the [review guide](../../../docs/REVIEW.md). Apply its five questions and feedback procedure. For a blind trial disclose prior evidence only after independent reports. Check material findings against sources. Combine common causes, retain independent attribution, and explain disagreements.

### Deliver the verdict

Identify the completed stage and target. Account for each material challenge or supplied finding ID with its enforcing owner, evidence or proposed test, and any uncovered case. For every proposed blocker, [trace the prerequisites to supported use](../../../docs/REVIEW.md#decide-what-must-change) and state the impact. Separate observed failures from static traces. Flag follow-ups for the developer to ticket. Missing required evidence keeps the review pending.

Write `verdict.md` and return its path and one prioritized summary with scope, coverage, evidence gaps and verdict. Include reproduction or precise locations, consequence, smallest correction and verification per finding. Separate blockers, required improvements and suggestions. Flag recurring incidents for the developer. A clean review needs no invented findings.

## Specialist

Carry out the assigned [perspective](perspectives.md) directly. Write the assigned report and confirm completion to the coordinator with its path, independent evidence and limits. You are assessing the product or proposal, not running the developer checkpoint workflow.
