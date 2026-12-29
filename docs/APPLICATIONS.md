# Local applications

Attach a board to Work and another to Kitchen. They share the installed release. Each has its own columns, placements, edit receipts and version selection. Opening Work from another space shows the same board. A node can have one attached app. Detach keeps its data for reattachment.

## Trust and updates

Only install local code you trust. The desktop asks for approval of an exact release before its first use. Check the app ID, version and backend command. A backend runs with your local permissions. Separate data directories prevent accidental sharing between boards but cannot confine arbitrary code.

Installing a release makes it available for selection. Existing boards keep their pins. Try a new version on Kitchen, check it and then update Work separately. A compatible rollback keeps the latest board edits. An incompatible storage format requires a migration outside this workflow.

A command issued while the desktop is closed can remain pending. On startup Rig opens the note and restores the confirmed catalog while it processes pending changes. If Core cannot confirm a switch or detach, the affected app stays unavailable until Rig reconciles the request. Other boards keep working. The desktop coordinates both windows before changing an attachment. Resolve open dialogs and outstanding saves first. If a switch reports an uncertain result, restart Rig before editing. Do not delete a pin to reset an instance.

## Manage a node

The file browser lists the attached app alongside **Note** and **History**. You can switch between the board, files and the note without closing your board draft.

Use **Apps** in the node heading to approve a release, attach it, set the opening view, switch versions or detach. Check the version on the intended node before switching. Selecting a previously installed version rolls back that instance. The release list is shared by the profile.

Use `rig app install DIR --profile DIR` with the bundle directory first and the Rig profile second. Use `rig app list --profile DIR` for releases, pending requests, instances and the current revision for each node. Use zero for a node with no revision. Management requests take these forms with `--profile DIR --revision N --request-id UUID` appended to each command.

```text
rig app attach NODE APP VERSION [--default app|notes]
rig app default NODE app|notes
rig app switch NODE VERSION
rig app detach NODE
```

Generate a fresh UUID for each decision. If a reply goes missing, look up `rig app status UUID --profile DIR` and reuse the same ID for an exact retry. If someone else changed the attachment, read the new selection before deciding again.

## Build a bundle

Use a persistent virtual environment for a real installation. The build records its absolute interpreter path. Keep that environment available while any installed version uses it. Rig never downloads dependencies when mounting an app.

```sh
uv venv --python 3.12 .rig/venv
uv pip sync --python .rig/venv/bin/python examples/apps/requirements.txt
.rig/venv/bin/python examples/apps/build.py examples/apps/counter /tmp/counter-release
```

Choose an unused output directory. The [static example](../examples/apps/static) needs no build or Python environment.

## Verify with disposable profiles

Use the usual Linux desktop build dependencies plus uv, Python 3.12 and Chromium. Set CHROMIUM if Chromium lives outside /usr/bin. Install the test environment once in the worktree.

```sh
npm ci
uv venv --python 3.12 .rig/venv
uv pip sync --python .rig/venv/bin/python examples/apps/requirements.txt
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

The frontend uses relative URLs. Opening a second view creates another origin. Both origins use one instance backend. The gateway supports small JSON requests up to 1 MiB and streams responses, including server-sent events. It does not implement WebSocket upgrades, large uploads or remote transport.

## What happens to a move

Suppose both views have revision 42. Each sends a different command with If-Match set to the quoted revision and an independent UUID as Idempotency-Key. The gateway records the request outside the guest session before forwarding it. The backend must commit the first change and its receipt together. The second change fails its revision check. The losing view keeps the attempted edit until the user resolves it.

A disconnected client cannot infer whether a command committed. Retry with exactly the same body, key and revision. The backend checks the receipt before the revision so that a retry after another edit still recovers the original outcome. Read current state again after recovery. A successful socket write is insufficient evidence that the guest received the result. Only the matching acknowledgement clears the pending record. If the local write fails, the desktop holds the submission in memory for that window slot without forwarding it. Return from Notes to retry or discard it before exiting. Normal close waits for resolution. A crash can still lose that memory-only copy.

## Release boundaries

Publishing a version leaves existing pins alone. Before a switch, the host checks for open dialogs and the data-rig-dirty attribute and pauses input in each affected view. Apps must set that attribute synchronously while they hold an unresolved command. The example client also exposes its unresolved request through a read-only window.rigPendingCommand getter. When a user leaves the view, Rig pauses access and collects that request. An open form with unsent text keeps its guest alive but hidden. Return to the board to finish the edit or explicitly discard it. This covers a POST still queued in Chromium. A guest crash or hang before the request reaches Rig can still lose the input. A dirty or unresponsive view vetoes a version switch. The host also checks inactive slots, retires the affected views, cancels streams, drains requests and checks again for pending commands. Refuse to switch while the outcome of a command is unresolved. Keep both trusted documents and unrelated guests alive. Replace the affected guests on the chosen release. The host accepts compatible data formats only. Rollback must preserve edits made since upgrade. If a selection file was renamed but directory sync failed, both windows refuse edits until the user restarts Rig to verify the selected release.

## Recovery

Core stores registration, approvals, attachment metadata and management requests in SQLite. Under the profile, `apps/<generation>/versions` holds installed releases, `instances` holds private pins and data, and `pending` holds unconfirmed submissions. The generation in SQLite selects the matching files. Keep each database backup and its companion `backup-*.sqlite.apps` directory together. Existing installations need the [launcher maintenance](LAUNCHER.md) step for the updated packaging and rollback paths. Restoring the database alone can leave a reference to missing or newer data.

An app rollback changes one executable version. A [Rig deployment rollback](../deploy/rig-deploy) that requires restoring a database can also revert every board to its state at backup time. Read the confirmation before accepting. A backup from before app support has no boards. Keep the current recovery copy and any external Python environments needed by those releases.
