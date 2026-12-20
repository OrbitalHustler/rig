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

Start Herdr App and Rig with the same desktop session environment. A shell-only
`RIG_PROFILE_DIR` is invisible to an independently launched App. Restart both
with matching inputs after changing profiles. The selected release resolves
the inherited override or XDG default at each poll, even before Rig opens.
An unavailable release, missing database or rejected selector clears badges.
Neither terminal arguments nor open Rig windows select a database.

**Automatic startup limit.** The desktop core and filtered command environment
pass XDG_DATA_HOME but drop RIG_PROFILE_DIR. Until this changes, start Herdr
separately with the same override when using a custom profile. The proposed
change is to pass the canonical database parent as RIG_PROFILE_DIR only to
`herdr::show` when starting App. Test against a populated default, including
that provider commands still receive no override. An already running App keeps
its own environment.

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
in `~/.local/bin`, bubblewrap, Xvfb, xdpyinfo, xdotool, software GL) plus ImageMagick 7 and the project Electron distribution.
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
Inspect expanded.png and folded.png for saved names, page counts and the leading native status.
Click a page header to fold or reopen its rows. Spaces preserves manual order,
so separate runs of a page fold together. Priority ranks within Pinned and
unpinned agents separately. Unpinned idle agents remain in the native Idle section.
The compact rail still opens individual terminals. Fold choices reset on restart.
The automatic tint checks assume the fixture's default light layout at 1280×768.
