# Working on Rig

At the start of each development session, read [the product vision](docs/VISION.md), [the engineering guide](docs/ENGINEERING.md) and [the architecture map](docs/ARCHITECTURE.md) in full. Read the relevant [roadmap](docs/PLAN.md) milestone for scope and check the [review history](docs/PLAN.md#review-history) for relevant past failures. Keep the map accurate when boundaries change.

If assigned a review role, follow [rig-review](.agents/skills/rig-review/SKILL.md) directly. It specifies when to read project context so reviewers can form independent judgments.

## Review checkpoints

Use [rig-review](.agents/skills/rig-review/SKILL.md) at the checkpoints below. Read its instructions directly if skill discovery is unavailable. Reviewers leave project files untouched. Their only persistent writes are assigned [review reports](.agents/skills/rig-review/references/reports.md). Respect explicit no-write requests.

- For every change, consider simplification and verify the affected behavior. Routine local edits need only a self-check.
- For a new feature, significant change, nontrivial bug fix or change to ownership, lifecycle, persistence, protocol, permissions or cross-component behavior, use [rig-design](.agents/skills/rig-design/SKILL.md) to prepare a proposal. Then run independent design review before implementation. Read the skill directly if discovery is unavailable. Revisit it if the approach changes materially.
- After a significant implementation or bug fix, run relevant checks and review the complete change before marking it ready or committing. Include changes to tests and verification rules. Resolve supported findings and reverify affected paths.
- Before closing a milestone, revisit the [friction log](docs/FRICTION.md), run cumulative review and record the outcome in the roadmap. For a new recurrence or competing owners across changes, follow the [feedback procedure](docs/REVIEW.md#detect-what-reviews-miss) for one focused cumulative review per incident.

The developer starts each review round with a fresh coordinator (`fork_turns="none"`). Send the original requirements, mode, repository path, exact scope or baseline and how to verify it. For design review supply the current round’s proposal separately from the original user requirements. Withhold the developer's rationale, prior findings and verdicts. The coordinator selects and briefs specialists. Specialists return evidence to the coordinator.

The developer assesses findings and owns fixes, verification and [review rounds](docs/REVIEW.md#when-to-repeat-a-review). If required independent coverage is unavailable, report the checkpoint as pending. Self-checks cannot close it. Keep the change uncommitted until it clears review.

During implementation, follow the [edit and commit checks](docs/ENGINEERING.md#check-edits-and-commits). Record the first significant failure missed by earlier checks using [the feedback procedure](docs/REVIEW.md#detect-what-reviews-miss).
