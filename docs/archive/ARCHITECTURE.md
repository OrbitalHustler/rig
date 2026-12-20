> Historical ACP prototype. Ignore for desktop work. See the [current roadmap](../PLAN.md).

# Rig architecture

**Current state**. [Local checks](../../mise.toml) and [staged checks](../../scripts/files.mjs) protect source edits. [Fixtures](../../scripts/files.test.mjs) exercise partially staged changes.

Use this page to find where a decision lives and what happens when an operation fails. As each boundary lands, move its description from the proposal into the current state. Link to the entry point and the test that protects its most important guarantee. Keep deferred choices visibly separate.

## One local conversation

- [Axum and Tokio](../../src/main.rs) serve the Vite build on IPv4 loopback and require the exact listener Host and HTTP Origin on WebSocket upgrades. One instance owns a temporary root and one adapter process group. It reserves the workspace with an exclusive directory lock before checking emptiness and holds it through cleanup. On SIGINT, SIGTERM or adapter loss, the Linux server kills and reaps the group. On adapter loss it remains available to show the offline transcript.
- [The Rust client](../../src/chat.rs) negotiates ACP v1 over stdio with the official SDK. It owns one in-memory transcript and session, validates advertised mode and permission choices and publishes snapshots. The chat admits a prompt only for the displayed turn and effective advertised mode, or no mode when the session has none. Only the submitting socket receives the admission result. A permission waits on its own reply. Cancellation drops pending replies, suppresses further text and waits for the terminal prompt result. A cancellation timeout takes the adapter offline. A terminal transition records the active turn outcome and marks unfinished tools interrupted. ACP has no turn ID for chunks, so the adapter must honor the terminal response boundary.
- [React and assistant-ui](../../web/main.tsx) render snapshots through ExternalStoreRuntime and send commands. The composer keeps one outstanding draft until the server accepts it. Rejection retains the draft and a lost acknowledgment leaves delivery uncertain. Reloading receives the current snapshot and discards local drafts. Closing a tab leaves the turn running. Restarting Rig discards history.
- [Playwright](../../tests/chat.spec.ts) drives the [scripted executable](../../scripts/agent.mjs) through the same pipes as the opt-in Claude adapter. It covers approval, cancellation, process exit, isolation, reset and origin rejection.

## Deferred boundaries

SQLite history, multiple chats, resource management and SSH access remain proposed. Each machine will run its own Rig server.

A **chat** belongs to a host and retains its history. An **ACP session** represents the agent's context. A **process** consumes resources while it runs. A **turn** connects a prompt to its updates. Keep those identities separate.

- Start with one adapter per live chat for failure isolation. Track descendants and verify cleanup on stop, crash and shutdown. Measure before sharing adapters or choosing eviction defaults.
- Keep active turns and pending approvals safe from idle eviction. Resolve each approval only for its originating request. Keep dispatch responsive while the user decides.
- Discover modes and resume support from each adapter. Reconcile replay with stored history. A reconnect must never resend a prompt or silently replace lost context.
- Show the execution host before running a command. Keep files, credentials and stored history on that host by default. Use [Herdr's saved machines](https://herdr.dev/tui/docs/connecting-machines/) as a reference. Test local and remote hosts with separate instances, including identical chat IDs and a dropped connection.
