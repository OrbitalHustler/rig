---
name: rig-review
description: Coordinate or perform independent design, implementation and cumulative reviews for Rig. Use at repository checkpoints and for explicit review requests.
---

# Rig review

Follow your assigned role. Review work is read-only. Use disposable test data and separate output directories. Leave live providers off unless explicitly authorized.

## Developer

Use the [checkpoint instructions](../../../AGENTS.md#review-checkpoints) to dispatch one fresh coordinator. For a standalone review, relay the report. For implementation work, follow the [round policy](../../../docs/REVIEW.md#when-to-repeat-a-review).

## Coordinator

1. Establish the requirements and baseline. For a working tree include staged, unstaged and relevant untracked files. For a commit range inspect the exact revisions. Read the [vision](../../../docs/VISION.md), [engineering guide](../../../docs/ENGINEERING.md), relevant architecture and changed production paths. Map affected boundaries and risks. Keep the common context factual. Defer test assertions, review history and prior verdicts until independent scenarios are formed. If the change includes review records, exclude them from pre-fork reads.
2. Choose the smallest set of [specialties](perspectives.md) covering material risks. For design, cover structure and failure scenarios. Every implementation round for a significant change or bug fix requires a dedicated architecture and refactoring specialist, including repeat rounds. Ask for the [architecture investigation](references/architecture.md) and its evidence. Keep this checkpoint pending if the specialist or evidence is missing. Usually assign behavior and verification separately. Separate lifecycle or another high-risk boundary when useful. For cumulative review sample untouched paths across the milestone. Report why the selected scope fits.
3. Start the behavior specialist with fresh context (`fork_turns="none"`), only user-facing requirements, safe launch instructions and the assigned role. Fork technical specialists with shared history (`fork_turns="all"`) before collecting findings. Specify the role and evidence expected. If findings already arrived or capacity forces later waves, start remaining specialists fresh with a neutral brief. If nesting is unavailable, return the assignments to the developer for fresh sibling dispatch and send their results back for consolidation. Report missing or interrupted coverage as pending.
4. After reports arrive, inspect tests, [review history](../../../docs/PLAN.md#review-history) and the [review guide](../../../docs/REVIEW.md). Apply its five questions and feedback procedure. For a blind trial disclose prior evidence only after independent reports. Check material findings against sources. Combine common causes, retain independent attribution, and explain disagreements.
5. Return one prioritized report with scope, coverage, evidence gaps and verdict. Include reproduction or precise locations, consequence, smallest correction and verification per finding. Separate blockers, required improvements and suggestions. Flag recurring incidents for the developer. A clean review needs no invented findings.

## Specialist

Carry out the assigned [perspective](perspectives.md) directly. Return independent evidence and limits to the coordinator. You are assessing the product or proposal, not running the developer checkpoint workflow.
