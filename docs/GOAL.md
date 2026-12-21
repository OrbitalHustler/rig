# One Core connection for live pages and the desktop lifecycle

Coordinate Rig pages #73 and #77 here. Mathieu's current order supersedes the two separate plans. The earlier Core cleanup is complete in Git history. See [the supported-use contract and review policy](../AGENTS.md#supported-use-contract).

## Delivery order

1. Fix #18 first. Reproduce the worker identity failure in a CLI-created thread after installation. A successful lookup must still prove identity. Preserve refusals and explicit one-time approval.
2. Review **one client lifecycle** for #78, #79, #83, #74 and #75. Start from Rig conversation #84's proposal. Cover launch, exclusive Core ownership, shared clients, subscription, committed sequence, reconnect, catch-up, page revisions and safe shutdown together. Review #80 and #81 as a pair, #82 separately, and #85 and #86 as a pair. Keep the same checkpoints across corrections.
3. Integrate the tracks below. Give each file one writer at a time. Hand off a verified snapshot before changing ownership.
4. #84 is the integration ticket. Exercise a disposable install, Core loss and bounded restart with and without Electron, normal close, tray Quit including veto, relaunch, activation and rollback. Verify exact drafts, positions, command conflicts, incident history, one owner and no repeated provider effects. Measure idle CPU before and after. Run the full local checks and relevant isolated end-to-end suites.
5. Report local commits, evidence and remaining limits. Wait for approval before deploying.

## Tracks and ownership

- A. #79 first. A session-only systemd user service retries Core failures a limited number of times. No login startup or resident Python supervisor. The versioned launcher opens or focuses Electron and ensures one Core. Deployment owns releases, drain, backup and rollback. Include #83 safe tray Quit. Then #75 adds Core notifications and desktop resync. Core owns committed change sequence and per-page revisions. Subscribe with the last seen sequence. On change or mismatch, reread through the authorized snapshot path. Retain the existing offline path. Never replace an unsaved draft silently.
- B. #80 and #81 own editor session, unsent replies, workspace layout, reading position and close veto together. #82 owns window state and activation in its own module. Transfer `desktop/workspace.ts`, layout, shared tests and editor integration from B to A before the desktop part of #75. Keep one writer for Electron main and preload.
- C. #85 and #86 own private append-only per-profile logs and the persistent lower-left error and recovery indicator. Integrate through shared entry points only after their previous owners hand off.
- D. Start #76 when the page revision contract is fixed. Provide JSON `rig page` tree, read, create, append, revision-checked write, move, subtree delete and restore through the authorized online and offline paths. Keep view state out of commands. Verify a complete task lifecycle while typing in the desktop.

## Operating rules

Use scoped Rig workers and separate worktrees. Record IDs before sending, register an exact wake and reconcile queue, history, notice, branch and files after resume and at least every two minutes while work is active. Read results before following up. Never replay an uncertain send. Keep this single ledger current and commit it with local integrations. Preserve Mathieu's README and mockups. No pushes, live tests, settings changes or worktree removal.

Ask Mathieu before **a third review round, a live data migration or any deploy**, including replacing the installed launcher. Test only with disposable profiles. Follow [Rig Design](../.agents/skills/rig-design/SKILL.md) and [Rig Review](../.agents/skills/rig-review/SKILL.md). The coordinator owns checks, independent reviews, fixes, merges and ticket updates.

## Ledger

- 2026-12-21 18:09 UTC C #85/#86 c531c85 integrated with A #79 and B #80 to #82 at 342bdf2. One coordinator combined singleton admission, activation and diagnostic events in desktop/main.cjs. Next #75 storage and live updates, D after revisions.
- 2026-12-21 18:09 UTC A #79/#83 77342c5 confirmed. R1 pending job and R2/R4 handoff reproduced, fixed and verified individually. Both reopen orders, veto, launcher death and pending stop passed. Disposable systemd unit removed. No third review. Next integrate incidents and hand off #75.
- 2026-12-21 18:06 UTC C #85/#86 C1 and C5 reproduced after focused review. Corrected and verified both alone, 13 checks passed, terminal write warning delivered to a test sink. A #79 R1 + R2/R4 in targeted verification, no third review.
- 2026-12-21 17:59 UTC A #79/#83 lifecycle79-code-HXeFYY and C #85/#86 incidents85-code-JPB6JB full implementation reviews complete. Reproduced late stop, old retry, bridge loss, failed startup, shutdown overrun and premature recovery. Corrections on d1df90d, real temporary service + isolated two-wait replay passed. Focused verification next. No live rollout.
- 2026-12-21 17:45 UTC B #80 to #82 beta/session-80 8d795f8 cleared. 113 desktop tests, six window tests and mise run check passed. Transfer workspace.ts to #75 after the Core changes. A real temporary systemd session verified three starts per minute, retry cap, manual recovery and clean drain. No installed changes.
- 2026-12-21 17:42 UTC A #79 and #83 request 6e650469-3005-45ab-93e7-f499a75446b4 complete. Reviewed handoff and exact queued wake, worker stopped. Coordinator owns runtime integration and real disposable service checks. B corrections verified in Electron and focused review cleared R1 to R4.
- 2026-12-21 17:39 UTC B #80 to #82 session80-code-Odmj2f R1 found four supported faults. Reproduced all four with isolated Electron. Corrected status, reply access, startup capture and narrow focus. Verifying timing in new tests before focused review.
- 2026-12-21 17:33 UTC A #74 and #79 combined design C1 to C3 cleared. B #82 fixed 1x1 placeholder and runtime-copy fixture, 10 affected desktop scenarios and 11 control/window tests passed, full rerun started. Baseline artifacts/tray-close/cpuBefore.log, 60 pages, 30.02 seconds, 2.60% of one CPU core.
- 2026-12-21 17:29 UTC A #79/#83 beta/lifecycle-79 ff7c343 6e650469-3005-45ab-93e7-f499a75446b4 dispatched and exact wake registered. Shared design A1 clear, C1 to C3 focused verification pending for A2/A3. C 942d9293-19c2-48f7-be79-081e4907e9be delivered modules and seven checks. #82 focused design clear, B full desktop suite in progress.
- 2026-12-21 17:27 UTC C #85/#86 beta/diagnostics-85 based on ff7c343. Request 942d9293-19c2-48f7-be79-081e4907e9be dispatched and wake registered. New diagnostics modules and dedicated tests only. Separate #82 verification covers the selected second-instance route.
- 2026-12-21 17:26 UTC #18 id18-design-av1woQ cleared and id18-code-fmxdVz R2 cleared. Full local check and corrected offline workflow passed, including nested PID refusal, three verified identities, two-worker delegation, wake, link and restart. No live approval or deployment.
- 2026-12-21 17:25 UTC A #74 and #79 single combined client design client73-77-design-1G67Ok in review. C #85 and #86 D1 and D2 cleared in focused design verification. #18 full tests passed, R1 shared-reader fixture race reproduced and fixed. Focused verification pending.
- 2026-12-21 17:20 UTC B #80 and #81 7f045bd4-9036-4929-bf56-aee7def35e0a completed and matched the registered wake, 17 focused checks passed. Both B workers stopped with uncommitted changes. Coordinator takes shared editor files through integration. C #85 and #86 design diag85-design-HIsR8f under review.
- 2026-12-21 17:17 UTC #18 c01504e. Reproduced the reported error in a real offline Codex tool with a CLI-created worker, isolated PID view and running Core. Same executable succeeds with process visibility. Design id18-design-av1woQ pending.
- 2026-12-21 17:16 UTC #73 and #77 combined at c01504e. No separate #73 worker outstanding. No release changes authorized. Request records and replies in artifacts/tray-close by ticket. Branches use nodes/<ticket>/rig under the Rig profile.
- 2026-12-21 17:16 UTC B #80 and #81 beta/session-80. Design d53274c2-03b5-421e-a67c-1341286e36ff completed, delayed notice reconciled. Implementation 7f045bd4-9036-4929-bf56-aee7def35e0a active, owns workspace.ts. #82 beta/window-82 7f0d6ec1-02b6-48d2-a9a1-abd1e7ab418c returned isolated window module and tests. No shared-file edits.
- 2026-12-21 17:15 UTC A #78 beta/runtime-design-78 711d5f48-48b2-4769-8a3c-d792a0de62bc returned systemd addendum. Fold #74 into it. C #85 beta/diagnostics-85 b14868be-df01-4be9-b5b1-3cad80cb75d5 returned proposal for #85 and #86.
- 2026-12-21 17:12 UTC #77 tray-close-workspace-design-VhSEJK R1 cleared session and window, flagged LF-1 delayed startup across Quit or rollback. Resolve in combined design. Mathieu selected session-only systemd with limited retries.
