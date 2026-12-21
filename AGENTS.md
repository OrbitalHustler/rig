# Working on Rig

At the start of each development session, read [the product vision](docs/VISION.md), [the engineering guide](docs/ENGINEERING.md) and [the architecture map](docs/ARCHITECTURE.md) in full. Read the [page interaction design](docs/PAGES.md) for editor, navigation or UI work. Read the [linked conversation design](docs/CONVERSATIONS.md) for conversation, agent or integration work. Read the relevant [roadmap](docs/PLAN.md) milestone for scope and check the [review history](docs/PLAN.md#review-history) for relevant past failures. Keep the map accurate when boundaries change.

Ignore `docs/archive/` for normal development and review. Consult it only for explicit historical research or maintenance of the legacy prototype. The active roadmap owns current scope.

If assigned a review role, follow [rig-review](.agents/skills/rig-review/SKILL.md) directly. It specifies when to read project context so reviewers can form independent judgments.

## Iterate quickly on the personal beta

**Target the current Rig version only.** Breaking changes are expected. Assume the desktop, Core, CLI and integrations move forward together. Unless Mathieu explicitly asks, skip backward compatibility, mixed-version support and rollback to older builds. Do not add shims, tests, tickets or review blockers for those scenarios. Apply this scope to every worker and reviewer.

Protect user data and verify restart and failure recovery on the current version. When a change affects existing data, describe the simplest one-time migration and get approval before touching live data.

Pick one useful action the user can try today. Before coding, explain briefly who owns the state, which likely next change the design should accommodate, and how to verify the action. Spend design time on decisions that are hard to undo. Implement the smallest end-to-end version. Leave future abstractions, configuration and UI out until something needs them.

Exercise the normal path and the failure most likely to break trust. Keep edits safe, report failures honestly and enforce access boundaries. Refactor duplication as it appears. Stop for real usage feedback once the slice works.

Record a deliberate shortcut with a plain unchecked item in [beta follow-ups](docs/PLAN.md#beta-follow-ups). Describe the current limit, when to revisit it and what will prove it resolved. Revisit relevant items when touching that behavior. Keep future features in their roadmap milestone. Avoid speculative edge-case lists or a second backlog in code.

Apply the checkpoints below to the coherent slice. Keep proposals proportional and group related edits in one review. On every pass, [judge reachability and impact](docs/REVIEW.md#decide-what-must-change) before making a finding block delivery. Keep rare but credible failures during supported use in scope.

## Review checkpoints

For isolated, disposable mockups and exploratory prototypes, skip formal design and independent review rounds unless explicitly requested. Self-check the work, exercise the interactions and inspect the visuals. Apply the usual checkpoints below before adapting any prototype for production or changing live integrations.

Use [rig-review](.agents/skills/rig-review/SKILL.md) at the checkpoints below. Read its instructions directly if skill discovery is unavailable. Reviewers leave project files untouched. Their only persistent writes are assigned [review reports](.agents/skills/rig-review/references/reports.md). Respect explicit no-write requests.

- For every change, consider simplification and verify the affected behavior. Routine local edits need only a self-check.
- For a new feature, significant change, nontrivial bug fix or change to ownership, lifecycle, persistence, protocol, permissions or cross-component behavior, use [rig-design](.agents/skills/rig-design/SKILL.md) to prepare a proposal. Then run independent design review before implementation. Read the skill directly if discovery is unavailable. Revisit it if the approach changes materially.
- After a significant implementation or bug fix, run relevant checks and review the complete change before marking it ready or committing. Include changes to tests and verification rules. Resolve supported findings and reverify affected paths.
- Before closing a milestone, revisit the [friction log](docs/FRICTION.md), run cumulative review across changes and record the outcome in the roadmap. Group recurrences and competing owners for this checkpoint using the [feedback procedure](docs/REVIEW.md#detect-what-reviews-miss).

The developer starts each pass with a fresh coordinator (`fork_turns="none"`). Send the original requirements, mode, repository path, exact scope, baseline, target and verification instructions. Supply a design proposal separately. For the first full pass, withhold rationale, prior findings and verdicts. The coordinator briefs multiple specialists and combines their evidence.

For corrections, send the reviewed snapshot, exact delta and finding IDs with their expected outcomes. Follow the [round policy](docs/REVIEW.md#when-to-repeat-a-review) for focused verification, what can still block and what to ticket. The developer owns fixes and checks. Missing independent coverage keeps the checkpoint pending. Keep the change uncommitted until it clears review.

During implementation, follow the [edit and commit checks](docs/ENGINEERING.md#check-edits-and-commits). Record the first significant failure missed by earlier checks using [the feedback procedure](docs/REVIEW.md#detect-what-reviews-miss).
