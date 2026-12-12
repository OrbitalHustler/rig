# Engineering Rig

Someone starting from a clean checkout should be able to reproduce a feature, manipulate its environment, observe failures, reset the instance and verify the result independently. Ask how they would do that whenever you design a change.

The [roadmap](PLAN.md) tracks what we are building. The [seed](seed.md) preserves the original research. Verify version-specific claims when selecting dependencies.

## Start with the first conversation

Build the development environment alongside the first working chat. A contributor should be able to run the entire browser-to-agent path without a provider account.

- Provide one command to start a fresh instance. Print its URL, instance ID, data directory, workspace, log path and agent mode.
- Configure the listener, storage, workspace and agent command per instance. Bind an available loopback port directly. Give each instance its own temporary directories and child processes.
- Launch a small scripted Agent Client Protocol (ACP) executable over the same standard input and output pipes as a real adapter. Start with streaming, permission requests and cancellation.
- Trace events with stable identifiers from the first prompt. Give browser controls accessible names and expose visible progress, error and completion states.
- Drive the first conversation in headless Chromium with Playwright. Run two instances concurrently and confirm that messages, files and shutdown stay isolated. Reset by destroying and recreating one instance.

> [!IMPORTANT]
> Keep development runs independent of real profiles, credentials and workspaces. Pass only the environment needed by the simulator. An isolated data directory alone cannot contain arbitrary code. Use trusted fixtures and make live provider runs explicit.

## Preserve architecture and ownership

Check the [architecture map](ARCHITECTURE.md) when changing ownership, interfaces, persistence, process lifetimes or failure handling. Compare it with the code and tests. If a change deliberately moves a boundary, update the map and explain why in the same change. Investigate accidental drift before editing the map to match it.

## Refactor as behavior changes

Write the simplest code that expresses today's behavior. On every change, read the surrounding code and ask what now has to change together.

- Give a repeated rule one home. Extract a helper when it clarifies that rule. Similar-looking code can stay separate when it changes for different reasons.
- Move a responsibility into a focused module when it develops its own state, lifecycle or tests. Avoid speculative interfaces. Check for a maintained library before writing a utility.
- Separate decisions from effects. For example, let eviction policy select eligible sessions from a snapshot, a time and a policy. The caller rechecks eligibility before stopping processes.
- Use Rust enums and exhaustive matching to rule out contradictory states. Keep independent concepts separate. A disconnected browser and a running turn can coexist.
- Make useful refactors in the same change and verify behavior before and after. Apply the same standard to tests and fixtures.

## Test the behavior that could break

Begin a bug fix by reproducing it end to end as a user would. Preserve the failure in a deterministic regression test. Use the narrowest additional test that explains the underlying rule.

| Risk | Evidence |
| ---| --- |
| Policy or state transition | Boundary cases, invalid transitions and exhaustive matches |
| Event ordering | Scripted checkpoints and explicit acknowledgments |
| Persistence and recovery | Real temporary SQLite database, restart and replay |
| Process leaks | Real child processes, exit status and descendant checks |
| Browser behavior | Playwright interactions, visible assertions and screenshots |
| Provider compatibility | Separate opt-in smoke tests with Claude and Codex |

Use real temporary files, Git repositories, sockets and processes when cheap. Use separate scratch repositories for concurrent edits. Seed generated inputs and save failing cases. Pass time into decisions or advance Tokio's paused clock for timers. Wait for observable conditions with bounded deadlines. Arbitrary sleeps make races harder to reproduce.

Set up unrelated state programmatically. Exercise the feature through its user-facing interface. Prefer roles and labels in Playwright. Inspect screenshots for layout defects, including long output, narrow windows and collapsed panels. Investigate flaky checks and lint failures at their source.

### Reproduce cancellation during streaming

A stale update from a cancelled turn must never appear in its successor. A deterministic browser test can force the race.

1. Start a scripted conversation and wait until the browser shows the first chunk.
2. Click Cancel and wait for the simulator to receive the cancellation. Hold back the last chunk and the terminal response.
3. Try to send the second prompt. If Rig queues it or disables input, verify that behavior. Release the old chunk and terminal response, then submit the second prompt if needed.
4. Wait for the second turn to complete. Verify its exact content and check the transcript again after reload when persistence is available.
5. Check the trace for the event ordering. If the protocol cannot attribute a late chunk, test the turn boundary that prevents ambiguous delivery. Never assume the adapter supplies a turn ID.

Reuse the scenario for manual exploration. Extend the simulator as failures arise, including hangs, process exits, malformed events and pending approvals. Keep its controls outside the production server.

## Diagnose and verify

Use structured Rust tracing to follow an action across host, chat, session, process, connection, turn and request where relevant. Record transitions, timing and outcomes. Exclude credentials, prompts, file contents and tool output by default.

On failure, retain the scenario, random seed if relevant, server and simulator logs, and useful browser traces or screenshots in a per-run artifact directory. Treat artifacts as sensitive. Clean up owned processes and temporary data even when a test fails. Make it easy to rerun just the failing case.

Aim for full coverage of small pure rules and every meaningful permission outcome. Use `cargo llvm-cov` to inspect uncovered code and changed code. Avoid a global 100% gate. Ask whether a plausible defect would fail a test. Use property tests with proptest for invariants such as replay idempotence, and periodically try `cargo mutants` on critical rules to reveal weak assertions.

For performance changes, run the same [benchmark](PLAN.md#benchmark-and-decision-log) before and after. Report trade-offs such as memory saved versus resume latency. Distinguish simulator overhead from live provider measurements.

## Check edits and commits

Apply these checks as tooling lands in [milestone one](PLAN.md#1-one-real-conversation). Report unavailable checks honestly.

- After each coherent edit batch, format the files you touched and inspect the diff for unrelated changes. Preserve other people's edits. Run focused tests while iterating.
- Before each commit, run the full local check and relevant end-to-end tests. Check that the intended commit includes the tested changes. If partial staging changes behavior, verify the staged snapshot in isolation.
- Keep the commit hook fast and read-only. Check the staged contents directly. Never implicitly stage fixes. Repeat full verification in continuous integration from a clean checkout.

## Grow the tooling with the product

These are proposed command names. Document actual prerequisites and runnable examples as each command lands.

| Target | Purpose |
| --- | --- |
| `mise run dev` | Disposable instance with simulated agents |
| `mise run test` | Fast deterministic checks |
| `mise run e2e` | Isolated browser suite with automatic teardown |
| `mise run check` | Formatting, lint, types and deterministic tests |
| `mise run demo busy` | Interactive scenario shared with tests |
| `mise run test-live` | Explicit provider compatibility checks with real credentials and potential cost |
| `mise run bench` | Repeatable workloads and comparable measurements |

Add named scenarios as features arrive. Share setup across manual exploration, browser tests and benchmarks. Preserve sanitized ACP recordings when replay helps reproduce provider behavior. Add inspection commands, snapshots, network fault simulation or a separate agent tool interface only when repeated tasks justify them.

Use [Rig Review](../.agents/skills/rig-review/SKILL.md) to challenge significant proposals and inspect the resulting implementation. A useful review identifies a concrete failure or maintenance cost, a simpler correction and a way to verify it.
