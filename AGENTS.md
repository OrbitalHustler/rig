# Working on Rig

Reviewers go directly to [rig-review](.agents/skills/rig-review/SKILL.md) to preserve independence. Developers read the [vision](docs/VISION.md), [engineering guide](docs/ENGINEERING.md) and [architecture map](docs/ARCHITECTURE.md) in full. Check the relevant [milestone](docs/PLAN.md) and [review history](docs/PLAN.md#review-history). Read [Pages](docs/PAGES.md) for UI work and [Conversations](docs/CONVERSATIONS.md) for agent and integration work. Keep the map accurate. Ignore `docs/archive/` except for explicit history or legacy maintenance.

## Iterate quickly on the personal beta

Before coding, explain the smallest useful action, who owns its state, what likely change the design should accommodate and how to verify it. Exercise success and the failure most likely to break trust. Refactor duplication as it appears.

Work autonomously. Ask Mathieu only about design decisions he would see or feel. You may deploy and restart Rig locally and push to GitHub. Preserve unsaved text, verify a backup for every deployment, check the installed app afterwards and return to the old release if that check fails. Check outgoing commits for secrets and private text before each push. Stop and report a failed or suspect deployment or push. This authorization excludes deleting user data and stopping, moving or restarting shared Codex or Herdr.

Record deliberate shortcuts within scope in [beta follow-ups](docs/PLAN.md#beta-follow-ups) with the limit, revisit trigger and acceptance check. Keep future work in the roadmap.

## Supported-use contract

This contract is the scope for all implementation, review and testing. Step 1 makes AGENTS.md its single owner.

**In scope.** Failures here must be handled correctly:

- One profile, used by the desktop, CLI, Core, Herdr sidebar and launcher from the same current release, including concurrently.
- Death of any process at any point: desktop, Core, CLI, worker, Herdr, the Codex daemon. Also power loss and OS restart, followed by recovery on the next launch.
- Provider and network failures: lost replies, timeouts, daemon restarts, refused requests.
- Release staging, activation, rollback and backup through rig-deploy.
- Access boundaries: a caller without proof of access cannot read or act through Core.
- I/O errors on Rig's own writes, such as a full disk or denied permissions. Report them honestly and keep the user's text. Do not build recovery machinery for them.

**Out of scope.** Do not guard, test, ticket or document these beyond one statement in the contract:

- Any process other than a Rig component creating, modifying, replacing, moving, deleting or restoring files inside the profile while any Rig component runs. That covers users editing by hand, the sqlite3 shell, sync tools, backup restores and editors. The rule for users is: Rig owns the profile while it runs.
- A database hand-edited or corrupted beyond what SQLite recovery and the startup integrity check already handle.
- Malformed input crossing an internal boundary between Rig components. Validate user-supplied input once, where it enters (CLI arguments, renderer requests through preload, provider replies), then pass typed values inward.
- Mixed versions, older builds and migration from them (already excluded in AGENTS.md).
- Scale beyond a personal profile until pain is measured in real use.

**Structural guarantee replacing per-call checks.** Core holds the exclusive owner lock for a profile, clients hold shared locks, and the launcher takes the exclusive lock and drains clients before it replaces files. Verify a profile's identity once, when a process opens it. Do not re-verify on every request. If a supported path turns out to replace files while a client runs, fix that path so it drains and locks first. Do not compensate with scattered rechecks.

## Blocking bar and review policy

- A finding blocks only with a reproduction, or a precise call path through current code, that starts from a supported action and ends in a user-visible consequence. "Another process could replace the file" is not a path.
- A finding whose only path needs an out-of-scope precondition is closed as out of scope. It gets no follow-up item, no test and no doc note.
- Allow one initial review at the required level, then one focused verification if corrections are needed. If focused verification finds a new blocker that meets the bar, fix it and verify that fix alone. Never start a third round of any checkpoint without asking Mathieu. Suggestions never trigger a round.
- Every review brief you write must include this contract and blocking bar verbatim. It must also state that removing a protection for an out-of-scope scenario, together with its tests, is intended and is not a "weakened check". Reviewers who lack the contract will try to restore the guards.
- Keep work proportional. A doc-only or mechanical change needs a self-check, not an independent review.

## Review checkpoints

Choose the level by what the change can break. Give a one-line reason before implementation. Group related changes. Use different levels for independent parts only when each can ship separately. Use the highest applicable level for shared behavior and reclassify if the scope grows.

| Level | Examples and boundaries | Required review |
| --- | --- | --- |
| Visual | Spacing, styling or layout with unchanged interactions and state | Self-check the affected controls and layout. |
| Functional | Navigation, selection, focus, shortcuts or a file tree using existing access rules | One independent reviewer checks the implementation and tests before commit. Write a design only when useful. |
| Critical | Changes to access, permissions, persistence, recovery, concurrency, process lifetime, agent execution, delivery, protocols or ownership across components | Use [Rig Design](.agents/skills/rig-design/SKILL.md) and independently review the proposal before coding. Independently review the implementation and tests before commit. Use a coordinator and specialists at both checkpoints. |

Moving a panel becomes functional if it changes keyboard focus. Changing which agent receives a reply is critical. A new filesystem access boundary is critical even when the visible change is a file tree. If a risk emerges during implementation, pause the affected work and cover the missing checkpoint before proceeding.

For exploratory UI, follow [preview first](docs/ENGINEERING.md#preview-first). Exercise changed UI and inspect wide and narrow screenshots at every level. Every level requires targeted checks and the same [commit and release checks](docs/ENGINEERING.md#check-edits-and-commits). Self-check documentation, mechanical edits and disposable mockups. Exercise mockup interactions and inspect visuals.

Use [Rig Review](.agents/skills/rig-review/SKILL.md) for independent checkpoints. Start each pass with a fresh reviewer or coordinator (`fork_turns="none"`). Give every worker and reviewer the [contract](#supported-use-contract) and [blocking bar](#blocking-bar-and-review-policy) verbatim, including the instruction about intentional removals. Supply original requirements, level, mode, checkout, scope, baseline, target and verification instructions. Keep proposals separate. Withhold prior verdicts and rationale on the first pass.

Developers own fixes and verification. Reviewers write only assigned [reports](.agents/skills/rig-review/references/reports.md) unless asked for no writes. For corrections send the reviewed snapshot, exact delta, finding IDs and expected outcomes. Apply the [round cap](docs/REVIEW.md#when-to-repeat-a-review). Keep work uncommitted until required coverage and review clear.

At milestone close, revisit the [friction log](docs/FRICTION.md), review accumulated changes with the full team and record the outcome in the roadmap. Apply the [feedback procedure](docs/REVIEW.md#detect-what-reviews-miss) to missed supported failures.
