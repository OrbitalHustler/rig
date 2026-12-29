# Local application experiment

Use only invented nodes in a disposable profile. A backend runs as the current user. A private data directory keeps two boards independent but cannot confine arbitrary code.

## Run from the repository root

Use the usual Linux desktop build dependencies plus uv, Python 3.12 and Chromium. Set CHROMIUM if Chromium lives outside /usr/bin. Install the test environment once in the worktree.

```sh
npm ci
uv venv --python 3.12 .rig/venv
uv pip install --python .rig/venv/bin/python fastapi==0.170.3 uvicorn==0.58.0
mise run app-e2e
```

The [fixture](../desktop/apps/fixture.mjs) creates temporary nodes, a catalog and a private trial Core. The [Kanban scenario](../desktop/apps/kanban.test.mjs) installs one bundle on Work and Kitchen. It prepares a second release with a visible empty-column hint, selects each pin separately and reopens the first board. Look for work-board.png in the printed artifacts directory. Chromium captures the native guest separately from the desktop document.

## Package an example

Each directory contains rig.json, frontend/index.html and its assets. See the [counter manifest](../examples/apps/counter/rig.json). Set id and version to identify an immutable release. Change format for an incompatible data layout. Omit command for a static bundle. When present, the command is an argument array launched directly in the published directory. Bind HTTP to RIG_APP_SOCKET, store files in RIG_APP_DATA, answer GET /api/health with status 200 when ready and exit on standard input EOF. Use a single process. The host acquires a lifetime lock, passes it to the backend and defaults to a 15 minute idle timeout.

## What the browser sees

Each open view gets a loopback HTTP origin. The desktop supplies its credential on that origin alone. The [gateway](../desktop/apps/gateway.cjs) serves the bundle's frontend and strips the credential before forwarding backend traffic. A request without the right credential fails even if the caller guesses the port.

| Request | Owner | Result |
| --- | --- | --- |
| GET /rig/children | Rig | Live direct children of this attachment's node, by ID and title |
| POST /rig/open | Rig | Open one current child by ID in the originating window |
| GET /rig/pending | Rig | This view's unconfirmed command or null |
| DELETE /rig/pending | Rig | Acknowledge or discard the matching command by Idempotency-Key |
| /api/* | App | HTTP over the instance's private Unix socket |

The frontend uses relative URLs. Opening a second view creates another origin. Both origins use one instance backend. The prototype supports small JSON requests up to 1 MiB and streams responses, including server-sent events. It does not implement WebSocket upgrades, large uploads or remote transport.

## What happens to a move

Suppose both views have revision 42. Each sends a different command with If-Match set to the quoted revision and an independent UUID as Idempotency-Key. The gateway records the request outside the guest session before forwarding it. The backend must commit the first change and its receipt together. The second change fails its revision check. The losing view keeps the attempted edit until the user resolves it.

A disconnected client cannot infer whether a command committed. Retry with exactly the same body, key and revision. The backend checks the receipt before the revision so that a retry after another edit still recovers the original outcome. Read current state again after recovery. A successful socket write is insufficient evidence that the guest received the result. Only the matching acknowledgement clears the pending record. If the local write fails, the desktop holds the submission in memory for that window slot without forwarding it. Return from Notes to retry or discard it before exiting. A desktop restart loses that memory-only copy.

## Release boundaries

Publishing a version leaves existing pins alone. Before a switch, the host checks for open dialogs and the data-rig-dirty attribute and pauses input in each affected view. Apps must set that attribute synchronously while they hold an unresolved command. The example client also exposes its unresolved request through a read-only window.rigPendingCommand getter. When a user leaves the view, Rig revokes network access and collects that request before closing the guest. This covers a POST still queued in Chromium. A guest crash or hang before the request reaches Rig can still lose the input. A dirty or unresponsive view vetoes a version switch. The host also checks inactive slots, retires the affected views, cancels streams, drains requests and checks again for pending commands. Refuse to switch while the outcome of a command is unresolved. Keep both trusted documents and unrelated guests alive. Replace the affected guests on the chosen release. The prototype only supports compatible data formats. Rollback must preserve edits made since upgrade. If a selection file was renamed but directory sync failed, both windows refuse edits until the user restarts Rig to verify the selected release.

[Deployment backup](../deploy/rig-deploy) currently captures the Rig database. That backup cannot restore separately stored data, bundles and pins. A production release needs coordinated backup and restore, Core-owned registration and grants, a trusted package policy and process supervision. Background jobs, scheduling and distributed execution remain open.
