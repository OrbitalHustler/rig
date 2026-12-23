# Conversation foundations

**0.3 only.** Prove the candidate against a copy of the final backup with automation off. Confirm the release before starting any real jobs. Stop after the verified rollout and push.

Work autonomously under [the operating rules](../AGENTS.md#iterate-quickly-on-the-personal-beta). Ask Mathieu only about user-visible design decisions. Local Rig deployments, restarts and GitHub pushes are authorized with the backup, verification, rollback and privacy checks there. Stop and report any failed or suspect deployment or push. Never delete user data or stop, move or restart shared Codex or Herdr.

| Piece | Exit check |
| --- | --- |
| 0.1 Provider experiments | Measure terminal coexistence, uncertain delivery, goal pauses, missed turns, shutdown, 50-thread catch-up and workspace permissions. Leave the real reboot to Mathieu. |
| 0.2 Codex lifetime | An active turn survives Core closing, crashing and updating. |
| 0.3 Activation | Start Core with automation held, confirm the desktop can read, then enable automation. Test fresh install, failure and rollback with drafts. |
| 0.4 One writer | The desktop has its own connection. Only Core saves pages. Drafts survive an outage. |
| 0.5 Independent conversations | Chat, journal and Herdr work without a linked page. |
| 0.6 Page history | Save previous text, author and reason. Restore a chosen version. |

## Ledger

- 2026-12-23. 0.3. [Interruption tests](../deploy/test_activation.py) cover first install and eight upgrade boundaries. [Real Electron](../deploy/session.test.mjs) verified a vetoed close, a pending edit in both the backup and reopened profile, and an edit kept on rollback. [Private waits](../tests/wake/offline.mjs) stayed pending in the trial and delivered once after selection.
- 2026-12-23. 0.3 design. Drain edits and Core, check the backup, then test a disposable profile with a held Core and hidden editor. Discard the entire trial before selecting once. The selected release opens the original database and runs its normal transactional migration. Keep explicit restore for a consented downgrade.
- 2026-12-23. Deployed and pushed through `a60fc01`. Verified the backup, desktop, Core, schema 7 and conversation reads through the same running Codex.
- 2026-12-23. 0.2. A cold start now uses an independent Codex user service. The original turn and reply survived Core quit, SIGKILL and binary replacement in three private trials each. [Repeat the lifetime check](../experiments/codex/lifetime.py).
- 2026-12-23. [0.1](../experiments/codex/README.md) accepted at `c8062e5`. A second terminal pause sends an event even when the same second leaves the goal unchanged. A real reboot remains untested.
- 2026-12-23. Deployed and pushed through `f28d309`. Verified backup integrity, schema 7, healthy desktop and Core, and Pause recovery on the installed build with disposable data.
