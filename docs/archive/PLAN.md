> Historical ACP prototype. Ignore for desktop work. See the [current roadmap](../PLAN.md).

# Rig prototype

The [product vision](../VISION.md) explains where Rig is headed. For this prototype, I want to work with coding agents on my laptop and a remote work machine from one browser. The prototype should tell us how many conversations we can comfortably keep available, what an active agent costs, and how quickly we can bring a stopped session back.

Use this file to track implementation. Check off verified behavior, record measurements below, and update decisions when evidence changes them. Keep [the seed](seed.md) as background and follow [the engineering guide](../ENGINEERING.md) on every change.

## What using Rig should feel like

Open a chat with Claude Code or Codex in a chosen directory. Start a second chat while the first agent works. The sidebar shows which chats are running, waiting for approval, idle, or stopped. Switching chats never interrupts a turn. A collapsible inspector shows memory, CPU, and latency. Closing the inspector leaves a usable everyday chat app.

Eventually, expand **Local** and **Work** in the same sidebar. Every chat clearly identifies where commands run. If Work goes offline, Local keeps working. Reconnecting restores the remote view without resending a prompt.

## Implementation checklist

Work through the milestones in order. Apply the [day-one practices](../ENGINEERING.md#start-with-an-isolated-instance) from the first milestone.

### 1. One real conversation

Set up mechanical checks alongside the first source files.

- [x] Pin formatters and provide one command for changed files. Support format on save and document the equivalent agent command.
- [x] Add a fast, read-only pre-commit hook for staged formatting, whitespace and lint checks. Install it through documented project setup. Test a bad staged file with a clean working copy and the reverse. Confirm the index and working copy remain unchanged.
- [x] Implement `mise run check` for formatting, Rust compilation and Clippy, frontend type checking and linting, deterministic tests and documentation links. Include new files and check the entire project.
- [ ] Run the same checks plus isolated Playwright tests in continuous integration on pushes and pull requests. Verify a deliberately failing fixture fails the check even when local hooks are bypassed. Keep live providers opt-in.

Verify the first chat end to end.

- [x] Serve a Vite-built React and TypeScript page from a loopback-only Rust server using Axum and Tokio. Validate browser origins for WebSocket connections.
- [ ] Use the official Rust ACP SDK and stable ACP v1 over stdio to start the Claude adapter in a scratch directory. Record the actual SDK and adapter versions used.
- [ ] Stream a real prompt through the server to assistant-ui using ExternalStoreRuntime. Keep conversation state in the server and translate events for display at the UI boundary.
- [x] Display tool activity, handle permission requests without blocking other events, and support cancellation. Offer only modes advertised by the session, including Auto when available.
- [x] Verify a complete turn, approval, denial, cancellation, and clean process shutdown.

The [workflow](../../.github/workflows/check.yml) runs local checks and browser tests. A fresh clone of a disposable commit made with hooks bypassed rejected a new TypeScript file containing a debugger statement. Hosted execution remains unverified. The [browser suite](../../tests/chat.spec.ts) verifies the conversation scenarios with the simulator. Rust SDK 0.10.2 uses ACP v1. The installed Claude adapter reports 0.117.1. Its [live smoke test](../../tests/live.spec.ts) remains opt-in and unrun.

### 2. Concurrent chats and resource inspector

- [ ] Add Codex through ACP. Check capability differences with both agents.
- [ ] Create and switch between chats, route updates by chat, and keep background turns running. Verify that an approval in one chat never blocks or affects another.
- [ ] Start with one adapter per live chat. Track the whole process tree, including agent children. Show per-chat and server costs separately.
- [ ] Add manual stop and clear disconnected states. Test adapter failure, browser refresh, and server shutdown. Check for orphan processes.
- [ ] Review the main flows in headless Chromium with Playwright, including long tool output and the collapsed inspector.

### 3. Stop, resume, and measure

- [ ] Persist transcripts and agent session references locally in SQLite. Opening history should launch no processes.
- [ ] Resume on the next prompt when supported. Verify context survives and replay does not duplicate messages. Explain when a fresh session is required.
- [ ] Run the benchmark below. Compare a shared adapter with dedicated adapters where supported. Use the results to choose a live-session cap and idle timeout. Never evict a running turn or a pending approval.
- [ ] Repeat after enabling cleanup and verify that historical chats remain cheap.

### 4. Connect a second machine

- [ ] Run the same Rig server on a remote host. First verify remote-only use through SSH port forwarding.
- [ ] Try a saved SSH connection managed by the local Rig server. Show local and remote chats together, grouped by host, with separate resource totals.
- [ ] Test a dropped connection during a turn and during a permission request. Reconcile state on reconnect and verify local chats stay usable.

Decide later whether anything should sync between machines or be shared with other people.

## Scope

Defer task orchestration, steps, automatic worktrees, and custom approval policies until the chat prototype answers the performance questions.

## Benchmark and decision log

Run the same scripted workload per agent on the same host. Record hardware, OS, model, versions, prompt, repetitions, and sampling interval. Separate adapter startup to session ready from prompt submission to first visible text. Report peak and settled memory, CPU, process count, and memory reclaimed after stop. On Linux include PSS alongside RSS to account for shared pages. Count shared processes once per host.

| Scenario | Question |
| --- | --- |
| Empty Rig, then one empty chat | What does the server cost and when does agent memory appear? |
| One completed prompt, then five idle chats | How much memory does each warm chat retain? |
| Five simultaneous prompts | What peaks and how much does latency change? |
| Twenty stopped chats, then resume one | What does history cost and how long does resume take? |
| Repeated create, prompt, stop cycles | Does memory settle and do all children exit? |
| Fifty saved chats, five working | Is the target workflow comfortable on the test machine? |

No measurements yet. Record results here with links to raw data before choosing process sharing or cleanup defaults.

## Review history

The implementer records [missed failures](../REVIEW.md#detect-what-reviews-miss) here as they surface, starting with the first occurrence. At milestone close, add the reviewed baseline and scope, outcome and follow-ups. Link to durable evidence such as a regression test or commit. Keep one entry per underlying issue and append recurrences and verification results to it.

- First chat development. Compilation and type checks passed while the simulator sometimes finished with an empty reply. The SDK queues notifications separately from responses. The [client](../../src/chat.rs) now starts callbacks in wire order before polling the prompt result. The [fixture](../../scripts/agent.mjs) batches updates with completion and the [browser suite](../../tests/chat.spec.ts) checks exact replies and cancellation ordering.
  - **Permission callback recurrence**. During the follow-up fixes based on `3eb39c0`, a permission callback could emit a queued choice after cancellation reached the simulator. The first browser checks exercised Deny and Cancel separately. Batched clicks took the agent offline. The callback now rechecks its original turn and streaming state before replying. [The regression](../../src/chat.rs) also forces cancellation between selection and callback dispatch, including a successor turn. Focused cumulative review from `0f84b9b` confirmed the fix and reproduced the stale selection without the guard. It also found a startup case in the same dispatch path. A mode update could arrive alongside session creation before Rig knew the session ID. The client now retains the latest startup mode per session and applies only the matching one before Ready. The [batched startup test](../../tests/chat.spec.ts) failed before the correction.
- A width-only assertion missed the clipped end of a long reply on a narrow screen. Screenshot inspection caught it. The assistant-ui viewport now owns scrolling and the browser suite also checks the final scroll position.
- The initial mode test covered successful Auto selection only. Implementation review found that a successful acknowledgement could overwrite an adapter fallback. The [fallback scenario](../../tests/chat.spec.ts) reproduced Auto displayed while Default was effective. Rig now preserves explicit mode updates received during a switch.

### Follow-up review of the first chat

A blind specialist review of `0f84b9b..6cd8215` found issues after the initial cumulative review. The corrective change based on `3eb39c0` passed independent behavior, architecture and verification review with the simulator. Live Claude and hosted CI verification remain open.

- **Mode and submission**. In two tabs a delayed tab showed Default while a prompt ran in Auto. Concurrent submissions also cleared both drafts although only one was accepted. The [server](../../src/chat.rs) now checks turn and advertised mode and acknowledges admission on the submitting connection. The [composer](../../web/main.tsx) retains rejected and uncertain drafts. Delayed-tab and disconnect tests verify both outcomes.
- **Interrupted history**. Behavior and verification reviewers found that cancelling a permission left the earlier tool pending after reload and another turn. The [test](../../tests/chat.spec.ts) checked button removal. Terminal transitions now record the turn outcome and interrupt unfinished tools. Cancellation and crash tests check the transcript after reload.
- **Denial evidence**. The [simulator](../../scripts/agent.mjs) treated unexpected option IDs as denial. It now requires a live request and an advertised option. [Fixture tests](../../scripts/agent.test.mjs) exercise malformed, overlapping and replayed decisions. Chromium checks the exact denial and resulting tool status.
- **Workspace isolation**. Two concurrent starts with different paths to the same empty workspace reached Ready. The two-instance test only used separate generated paths. [The server](../../src/main.rs) now locks the directory before the emptiness check. [A simultaneous launch test](../../tests/chat.spec.ts) also checks reuse after shutdown.

### Milestone one cumulative review

Reviewed `75524d7..6cd8215` against the original tooling and conversation guarantees. No outstanding implementation findings or recurring ownership issues surfaced. [Browser coverage](../../tests/chat.spec.ts) includes all three misses above. The [friction log](../FRICTION.md) had no usage entries.

A clean local clone at `6cd8215` passed setup, full checks and six headless Chromium scenarios. In that disposable clone the installed hook rejected a staged `debugger;` with a clean working file and passed the reverse. Git tree and working file hashes stayed unchanged across both checks. After committing the failing fixture with `--no-verify`, `mise run check` rejected the clean checkout with Biome's `noDebugger` diagnostic. This bypass experiment was manual. [Automated fixtures](../../scripts/files.test.mjs) cover staged checks.

**Open verification**. Confirm the [workflow](../../.github/workflows/check.yml) on a hosted run and verify a real Claude conversation with explicit provider opt-in. The local review covers the simulator and adapter version only.
