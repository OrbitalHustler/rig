# Engineering Rig

Someone starting from a clean checkout should be able to reproduce a feature, manipulate its environment, observe failures, reset the instance and verify the result independently. Ask how they would do that whenever you design a change.

The [roadmap](PLAN.md) tracks what we are building. Verify version-specific claims when selecting dependencies.

## Start with an isolated instance

For the desktop app, provide a fresh profile independent of personal data. Make it easy to reopen the same profile to test persistence or start another to test isolation. Exercise the UI in Chromium and verify desktop-specific behavior in the real shell. Use the [active milestone](PLAN.md#first-increment) for acceptance scenarios.

For conversation experiments, simulate time, agent events, provider responses and interrupted delivery. Make it possible to inspect what woke a helper, what it could read and what changed. Run desktop Herdr App experiments in an isolated profile with dummy data. Never use personal sessions as test fixtures.

> [!IMPORTANT]
> Keep development runs independent of real profiles, credentials and workspaces. Pass only the environment needed by the simulator. An isolated data directory alone cannot contain arbitrary code. Use trusted fixtures and make live provider runs explicit.

## Preview first

For exploratory UI, build the smallest usable interaction in a worktree with an isolated profile and invented data. Keep the preview separate from the installed app.

Exercise the interaction in Playwright at wide and narrow widths. Compare the screenshots with the requested reference, including placement and scrolling. Resolve visible differences early. If the reference and brief disagree on a material choice, show Mathieu the discrepancy. With an agreed reference, proceed autonomously.

For an open design choice, show the running preview and the specific decision while changes are cheap. Iterate with focused checks. If asked for a preview only, stop there. Once the interaction is settled, verify the final change. Reuse check results for the exact same candidate.

## Preserve architecture and ownership

Check the [architecture map](ARCHITECTURE.md) when changing ownership, interfaces, persistence, process lifetimes or failure handling. Compare it with the code and tests. If a change deliberately moves a boundary, update the map and explain why in the same change. Investigate accidental drift before editing the map to match it.

## Keep operations correct across interruption

Follow the [supported-use contract](#supported-use-contract). For each effect, identify its owner, what confirms it and what survives restart. Test abrupt exit on both sides of confirmation with deterministic gates. Check the visible outcome, reopened state, access proof and effect count.

Preserve a confirmed provider result even if the sender exits or saving its receipt fails. Once execution is possible, missing confirmation means unknown. Never resend an unknown effect automatically. Reconcile from authoritative evidence. Keep drafts across errors, report failures and protect newer decisions from late results.

## Refactor as behavior changes

Write the simplest code that expresses today's behavior. On every change, read the surrounding code and ask what now has to change together.

- Give a repeated rule one home. Extract a helper when it clarifies that rule. Similar-looking code can stay separate when it changes for different reasons.
- Move a responsibility into a focused module when it develops its own state, lifecycle or tests. Avoid speculative interfaces. Check for a maintained library before writing a utility.
- Separate decisions from effects. For example, let eviction policy select eligible sessions from a snapshot, a time and a policy. The caller rechecks eligibility before stopping processes.
- Use Rust enums and exhaustive matching to rule out contradictory states. Keep independent concepts separate. A disconnected browser and a running turn can coexist.
- Make useful refactors in the same change and verify behavior before and after. Apply the same standard to tests and fixtures.

## Test the behavior that could break

Start with a supported user action and reproduce the bug end to end. Cover the failure deterministically. Validate user input at entry and test that boundary. Omit tests whose only precondition is [out of scope](#supported-use-contract).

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

### Make an ordering failure reproducible

Hold the result of revision A, complete revision B, then release A. Wait for evidence the application processed both and verify B remains visible. Repeat in ordinary order.

Establish which events each provider can actually distinguish. Control delivery with test fixtures and verify ordering through traces. Reuse the scenarios for manual exploration.

## Diagnose and verify

Use structured Rust tracing to follow an action across host, chat, session, process, connection, turn and request where relevant. Record transitions, timing and outcomes. Exclude credentials, prompts, file contents and tool output by default.

On failure, retain the scenario, random seed if relevant, server and simulator logs, and useful browser traces or screenshots in a per-run artifact directory. Treat artifacts as sensitive. Clean up owned processes and temporary data even when a test fails. Make it easy to rerun just the failing case.

Aim for full coverage of small pure rules and every meaningful permission outcome. Use `cargo llvm-cov` to inspect uncovered code and changed code. Avoid a global 100% gate. Ask whether a plausible defect would fail a test. Use property tests with proptest for invariants such as replay idempotence, and periodically try `cargo mutants` on critical rules to reveal weak assertions.

For performance changes, run the same reproducible workload before and after. Report trade-offs such as memory saved versus resume latency. Distinguish simulator overhead from live provider measurements.

## Check edits and commits

Apply these checks to every active milestone. Report unavailable checks honestly.

- After each coherent edit batch, format the files you touched and inspect the diff for unrelated changes. Preserve other people's edits. Run focused tests while iterating.
- Self-check doc-only and mechanical changes. For code, run the full local check and relevant end-to-end tests before committing. Check that the intended commit includes the tested changes. If partial staging changes behavior, verify the staged snapshot in isolation.
- Keep the commit hook fast and read-only. Check the staged contents directly. Never implicitly stage fixes. Before every release run `mise run check` and `mise run desktop-e2e` locally on the release candidate.

## Schedule local tests

`mise run test` runs the Core integration cases in four processes with separate temporary profiles. Use `python3 -B tests/wake/list.py Listing.test_offline_online_and_restart` to repeat one case. Set `RIG_CORE_TEST_CONCURRENCY` to change the worker count.

For a focused rerun, use `mise run desktop-test desktop/pages-recovery.test.mjs 'hidden Codex replies'`. Omit the name pattern for the whole file. The task builds the desktop and checks Chromium. Ordinary reruns can run while another checkout tests. Deadline and paint files wait for the suite lock. Keep the full desktop check for releases.

`mise run desktop-e2e` installs locked npm dependencies and the matching Playwright Chromium headless shell when needed. Browser tasks verify Chromium starts before joining the queue. Set `RIG_CHROMIUM` to skip the download and use a specific executable. The suite runs eight files at a time on machines with at least 24 available logical CPUs and six elsewhere. Control deadline and paint tests run alone with normal frame pacing. Control startup refusals use disposable profiles in the parallel batch.

`mise run app-e2e` runs four files at a time after automatic [app setup](APPLICATIONS.md#verify-with-disposable-profiles). Use `RIG_DESKTOP_TEST_CONCURRENCY` or `RIG_APP_TEST_CONCURRENCY` to change these limits. Set the corresponding value to 1 to debug serially.

Use `sharedEditor(t)` for single-window editor interactions that need one launch and one normal close. Each file can reuse an Electron host for up to eight cases. The fixture drains the window, clears browser storage and starts a fresh database and Core under the same profile lock. Use `desktop(t)` for startup, exit, restart, crash, custom profiles, apps, clipboard, multiple windows or changes to process-wide state.

Full browser suites use `flock` from util-linux to take turns across local checkouts. Each successful run records file durations in `target/desktop-test-times.json` or `target/apps-test-times.json`. The next run schedules the longest files first. The current file list always determines coverage, even when the timing file is absent or stale.

## Grow the tooling with the product

These are proposed command names. Document actual prerequisites and runnable examples as each command lands.

| Target | Purpose |
| --- | --- |
| `mise run dev` | Legacy chat with a simulated agent |
| `mise run test` | Fast deterministic checks |
| `mise run e2e` | Legacy chat browser suite with automatic teardown |
| `mise run check` | Formatting, lint, types and deterministic tests |
| `mise run demo busy` | Interactive scenario shared with tests |
| `mise run test-live` | Explicit provider compatibility checks with real credentials and potential cost |
| `mise run bench` | Repeatable workloads and comparable measurements |

Add named scenarios as features arrive. Share setup across manual exploration, browser tests and benchmarks. Preserve sanitized ACP recordings when replay helps reproduce provider behavior. Add inspection commands, snapshots, network fault simulation or a separate agent tool interface only when repeated tasks justify them.

## Supported-use contract

**In scope.** Handle these failures.

- One profile, used by the desktop, CLI, Core, Herdr sidebar and launcher from the same current release, including concurrently.
- Death of any process at any point, including the desktop, Core, CLI, worker, Herdr, the Codex daemon. Also power loss and OS restart, followed by recovery on the next launch.
- Provider and network failures, including lost replies, timeouts, daemon restarts, refused requests.
- Release staging, activation, rollback and backup through rig-deploy.
- Access boundaries. A caller without proof of access cannot read or act through Core.
- I/O errors on Rig's own writes, such as a full disk or denied permissions. Report them honestly and keep the user's text. Do not build recovery machinery for them.

**Out of scope.** Omit guards, tests and follow-ups for these scenarios.

- Any process other than a Rig component creating, modifying, replacing, moving, deleting or restoring files inside the profile while any Rig component runs. That covers users editing by hand, the sqlite3 shell, sync tools, backup restores and editors. Rig owns the profile while it runs.
- A database hand-edited or corrupted beyond what SQLite recovery and the startup integrity check already handle.
- Malformed input crossing an internal boundary between Rig components. Validate user-supplied input once, where it enters (CLI arguments, renderer requests through preload, provider replies), then pass typed values inward.
- Mixed versions, older builds and migration from them.
- Scale beyond a personal profile until pain is measured in real use.

**Structural guarantee replacing per-call checks.** Core holds the exclusive owner lock for a profile, clients hold shared locks, and the launcher takes the exclusive lock and drains clients before it replaces files. Verify a profile's identity once, when a process opens it. Do not re-verify on every request. If a supported path turns out to replace files while a client runs, fix that path so it drains and locks first. Do not compensate with scattered rechecks.
