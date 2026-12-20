# Rig sidebar discovery

For an installed clone, generate `source.js` once with the trusted absolute
[launcher](../../docs/LAUNCHER.md) path. For example,

```js
export const source = { binary: "/home/example/.local/bin/rig-pages" };
```

Use the actual home path. Keep the dispatcher link intact. Only the development
preview supplies a second `database` property and a matching build path. A
refresh preserves that choice. Switching an existing fixed clone to installed
mode requires a separate, deliberate change to this file once.

When Open starts Herdr App, Rig sets `RIG_PROFILE_DIR` on that launch to the
physical directory containing its database. Rig keeps this variable out of
provider commands. The sidebar resolves the inherited profile on each poll.
A missing database, rejected selector or unavailable release clears badges.

An already running App keeps its own profile even when another Rig profile
opens a terminal. That terminal can still open and focus. Only the App’s
selected profile can supply badges. To switch, quit App and use Open from the
desired profile. For independent startup, give both applications the same
desktop session override or XDG default. A shell-only override cannot reach
an independently launched App.

## Refresh the Rig sidebar

For an existing trusted Linux Herdr App 0.1.21 installation with a `sheet-side` clone named
`rig-side`. Requires Python 3, GNU patch, GNU mv with `--exchange --no-copy` and a filesystem
supporting atomic directory exchange. Run from the Rig checkout as the owner of the clone.

1. Quit Herdr App and keep it closed. Stop editing the clone. Confirm the intended layout
   already uses `rig-side` for Spaces and Agents and that its `source.js` points to the
   intended absolute dispatcher or preview paths. Validation loads trusted mod code.
   It checks the build, without verifying those paths or querying any sessions.
2. Check the explicit Herdr App configuration directory, adjusting it for a custom home.

   ```sh
   home="$HOME/.config/herdr-app"
   python3 desktop/sidebar/refresh.py "$home"
   ```

   Exit 0 means current. Exit 2 with `Stale` identifies recognized older files.
   Other errors need inspection. Leave unfamiliar edits or versions in place for manual review.
3. Only for a recognized stale clone, after approval, run

   ```sh
   python3 desktop/sidebar/refresh.py "$home" --apply
   python3 desktop/sidebar/refresh.py "$home"
   ```

   Save the printed undo command. The tool rebuilds from stock and the preview patch,
   changes only recognized old copies of `spaces.js`, `agents.js`, `rig.js` and `associations.js` in a private
   copy, runs `herdr-app check`, then exchanges directories. The original clone stays
   at `$home/rig-side-backup-*/rig-side`. Layout files stay in place and `source.js`
   keeps its exact contents. Repeating on a current clone creates no backup.
4. Reopen Herdr App. Allow a visible refresh cycle (two seconds). Look for the Rig
   mark and cyan background on verified Claude and Codex rows in both lists.
   A native space name can still say Rig after detach. Restored shells, ordinary
   agents and stale pins do not qualify. The sidebar never reattaches sessions.

**Rollback** with Herdr App closed. Use the exact printed exchange command once
with the matching backup. It keeps the displaced copy at the backup path.
If interrupted, check both copies before swapping. A path printed before the
exchange may still hold the staged copy. Review any subsequent local edits first.
Reopen the app after rollback. No layout or database restore is involved.

## Offline restart test

Use the native smoke prerequisites (standalone Codex, Claude, CCAM, hc and Herdr App
in `~/.local/bin`, bubblewrap, Xvfb, xdpyinfo, xdotool, software GL) plus ImageMagick 7, pgrep and the project Electron distribution.
Supply a new screenshot directory.

```sh
cargo build --locked
python3 desktop/sidebar/restart.py target/debug/rig-pages sidebar-shots
```

The command delegates to `desktop/native-smoke.py --restart BINARY SHOTS`. The shared
launcher runs the test with a private home, network namespace and virtual display.
It keeps completed screenshots even on failure or the 100-second timeout. It uses
the real app and native clients without accounts. The test-only `legacy.patch`
recreates the known clone in that home. The test compares both lists across
window exits and relaunches, including an ordinary Codex with the same space
name and a shell left by Ctrl+D. The fixture also switches the real dispatcher between two disposable release
trees. With B selected only the Codex client launched by A retains a badge.
The default control has its own live link. Compare its badge with both lists
after automatic startup and after opening that link again in the running App.
Inspect the PNGs for labels and badges.

Inspect expanded.png and folded.png for saved names, page counts and the leading native status.
Click a page header to fold or reopen its rows. Spaces preserves manual order,
so separate runs of a page fold together. Priority ranks within Pinned and
unpinned agents separately. Unpinned idle agents remain in the native Idle section.
The compact rail still opens individual terminals. Fold choices reset on restart.
The automatic tint checks assume the fixture's default light layout at 1280×768.
