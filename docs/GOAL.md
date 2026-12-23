# Conversation foundations

**0.2 is complete locally.** Keep the shared Codex independent of Rig and reuse a running daemon as it is. Wait for Mathieu before 0.3. No deployment or push.

| Piece | Exit check |
| --- | --- |
| 0.1 Provider experiments | Measure terminal coexistence, uncertain delivery, goal pauses, missed turns, shutdown, 50-thread catch-up and workspace permissions. Leave the real reboot to Mathieu. |
| 0.2 Codex lifetime | An active turn survives Core closing, crashing and updating. |
| 0.3 Activation | Start Core with automation held, confirm the desktop can read, then enable automation. Test fresh install, failure and rollback with drafts. |
| 0.4 One writer | The desktop has its own connection. Only Core saves pages. Drafts survive an outage. |
| 0.5 Independent conversations | Chat, journal and Herdr work without a linked page. |
| 0.6 Page history | Save previous text, author and reason. Restore a chosen version. |

## Ledger

- 2026-12-23. 0.2. A cold start now uses an independent Codex user service. The original turn and reply survived Core quit, SIGKILL and binary replacement in three private trials each. [Repeat the lifetime check](../experiments/codex/lifetime.py). No rollout. Stop before 0.3.
- 2026-12-23. [0.1](../experiments/codex/README.md) accepted at `c8062e5`. A second terminal pause sends an event even when the same second leaves the goal unchanged. A real reboot remains untested.
- 2026-12-23. Deployed and pushed through `f28d309`. Verified backup integrity, schema 7, healthy desktop and Core, and Pause recovery on the installed build with disposable data.
