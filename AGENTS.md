# Working on Rig

At the start of every session, read [the product vision](docs/VISION.md), [the engineering guide](docs/ENGINEERING.md) and [the architecture map](docs/ARCHITECTURE.md) in full. Read the relevant [roadmap](docs/PLAN.md) milestone for scope and check the [review history](docs/PLAN.md#review-history) for relevant past failures. Keep the map accurate when boundaries change.

## Review checkpoints

Use [rig-review](.agents/skills/rig-review/SKILL.md) at the checkpoints below. Read its instructions directly if skill discovery is unavailable. Review-only requests stay read-only. A review never triggers another review of itself.

- For every change, consider simplification and verify the affected behavior. Routine local edits need only a self-check.
- For a new feature or a change to ownership, lifecycle, persistence, protocol, permissions or cross-component behavior, run design review once a concrete approach exists and before implementation. Revisit it if the approach changes materially.
- After a significant implementation or bug fix, run relevant checks and review the complete change before marking it ready or committing. Include changes to tests and verification rules. Resolve supported findings and reverify affected paths.
- Before closing a milestone, revisit the [friction log](docs/FRICTION.md), run cumulative review and record the outcome in the roadmap. For a new recurrence or competing owners across changes, follow the [feedback procedure](docs/REVIEW.md#detect-what-reviews-miss) for one focused cumulative review per incident.

For every review, including explicitly requested reviews, spawn a new read-only reviewer with fresh context (use `fork_turns="none"` when available). Never reuse the design reviewer for implementation or cumulative review. Give the reviewer the original requirements, mode, repository path, scope or baseline, proposal or diff and verification evidence. Leave out the implementer's rationale and previous verdicts on this change. The reviewer runs the skill directly and never delegates.

The implementer evaluates findings, makes corrections and reruns affected checks. If a correction changes the design materially, request a fresh review. If independent review is unavailable, report the checkpoint as pending. Do not substitute self-review, mark the work ready, commit it or close the milestone while a required review is pending.

During implementation, follow the [edit and commit checks](docs/ENGINEERING.md#check-edits-and-commits). Record the first significant failure missed by earlier checks using [the feedback procedure](docs/REVIEW.md#detect-what-reviews-miss).
