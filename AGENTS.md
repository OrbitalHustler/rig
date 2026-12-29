# Working on Rig

Start with the task and the code it touches. Choose how to do the work. Read only the docs you need. Design notes, workers and independent reviews are optional.

Rig is a personal desktop app for organizing work in nodes and coordinating conversations. The Electron UI lives in `desktop/`. Rust Core (`src/core/`) owns the profile and commits changes through `desktop/src/`. Clients keep unsaved edits. See the [architecture map](docs/ARCHITECTURE.md#what-exists-today) for entry points and tests.

In a Rig conversation, run `rig whoami` from the original conversation directory before coordinating. When authorized, use [the CLI](docs/CLI.md) to add a worker, send a focused assignment and wait for results. If `conversation wait` returns `waiting: true`, end your turn. Rig will wake you.

When something slows you down building Rig, [send a brief message](docs/CLI.md#send-a-message) to **Developer experience (#128)** in Mathieu's Rig profile. Say what happened and what it cost if known. Omit private data and raw logs. Continue without waiting for a reply. Skip this in test profiles and in #128 itself.

## Iterate quickly on the personal beta

Test the changed behavior on a disposable profile. For UI changes, try the interaction and inspect the result. Follow the [checks for commits and releases](docs/ENGINEERING.md#check-edits-and-commits).

Work autonomously. Ask Mathieu only about design decisions he would see or feel. You may deploy and restart Rig locally and push to GitHub. Preserve unsaved text, verify a backup for every deployment, check the installed app afterwards and return to the old release if that check fails. Check outgoing commits for secrets and private text before each push. Stop and report a failed or suspect deployment or push. This authorization excludes deleting user data and stopping, moving or restarting shared Codex or Herdr.
