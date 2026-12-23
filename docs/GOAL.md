# Conversation foundations

Work on **0.1 only**. Test Codex in isolation, report evidence and open questions, then wait for Mathieu. Keep the experiments local. Each later piece needs its own go-ahead.

| Piece | Exit check |
| --- | --- |
| 0.1 Provider experiments | Measure terminal coexistence, uncertain delivery, goal pauses, missed turns, shutdown, 50-thread catch-up and workspace permissions. Leave the real reboot to Mathieu. |
| 0.2 Codex lifetime | An active turn survives Core closing, crashing and updating. |
| 0.3 Activation | Start Core with automation held, confirm the desktop can read, then enable automation. Test fresh install, failure and rollback with drafts. |
| 0.4 One writer | The desktop has its own connection. Only Core saves pages. Drafts survive an outage. |
| 0.5 Independent conversations | Chat, journal and Herdr work without a linked page. |
| 0.6 Page history | Save previous text, author and reason. Restore a chosen version. |

## Ledger

- 2026-12-23. [0.1 results and probes](../experiments/codex/README.md) are local. A real reboot remains untested. Wait for Mathieu before 0.2.
- 2026-12-23. Deployed and pushed through `f28d309`. Verified backup integrity, schema 7, healthy desktop and Core, and Pause recovery on the installed build with disposable data.
