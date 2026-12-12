# Rig architecture

**Current state**. [Local checks](../mise.toml) and [staged checks](../scripts/files.mjs) protect source edits. [Fixtures](../scripts/files.test.mjs) exercise partially staged changes. Application boundaries remain proposed.

Use this page to find where a decision lives and what happens when an operation fails. As each boundary lands, move its description from the proposal into the current state. Link to the entry point and the test that protects its most important guarantee. Keep deferred choices visibly separate.

## Proposed boundaries and guarantees

Each machine runs its own Rig server. The browser can disconnect without ending a turn. Keep each decision in the layer that owns its consequences.

| Boundary | Choice | Responsibility |
| --- | --- | --- |
| Browser | React, TypeScript, Vite | Navigation, rendering and input |
| Chat view | assistant-ui ExternalStoreRuntime | Present server state and forward actions |
| Server | Rust, Axum, Tokio, WebSocket | Authoritative state, commands and updates |
| Agent | Official Rust ACP SDK, stable v1 over stdio | Adapter lifecycle and capability negotiation |
| Storage | Host-local SQLite | History and session references across restarts |
| Remote access | SSH forwarding first | Reach a host without exposing its listener publicly |

Validate WebSocket origins. Route browser actions and programmatic setup through the same application operations. Keep ACP translation at the server boundary. A future command-line client can reuse those operations without duplicating policy.

A **chat** belongs to a host and retains its history. An **ACP session** represents the agent's context. A **process** consumes resources while it runs. A **turn** connects a prompt to its updates. Keep those identities separate.

- Start with one adapter per live chat for failure isolation. Track descendants and verify cleanup on stop, crash and shutdown. Measure before sharing adapters or choosing eviction defaults.
- Keep active turns and pending approvals safe from idle eviction. Resolve each approval only for its originating request. Keep dispatch responsive while the user decides.
- Discover modes and resume support from each adapter. Reconcile replay with stored history. A reconnect must never resend a prompt or silently replace lost context.
- Show the execution host before running a command. Keep files, credentials and stored history on that host by default. Use [Herdr's saved machines](https://herdr.dev/tui/docs/connecting-machines/) as a reference. Test local and remote hosts with separate instances, including identical chat IDs and a dropped connection.
