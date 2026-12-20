# Refresh the Rig sidebar

For an existing trusted Linux Herdr App 0.1.21 installation with a `sheet-side` clone named
`rig-side`. Requires Python 3, GNU patch, GNU mv with `--exchange --no-copy` and a filesystem
supporting atomic directory exchange. Run from the Rig checkout as the owner of the clone.

1. Quit Herdr App and keep it closed. Stop editing the clone. Confirm the intended layout
   already uses `rig-side` for Spaces and Agents and that its `source.js` points to the
   intended absolute Rig executable and database. Validation loads trusted mod code.
   It checks the build, without verifying those paths or querying any sessions.
2. Check the explicit Herdr App configuration directory, adjusting it for a custom home.

   ```sh
   home="$HOME/.config/herdr-app"
   python3 desktop/sidebar/refresh.py "$home"
   ```

   Exit 0 means current. Exit 2 with `Stale` identifies the known Claude-only files.
   Other errors need inspection. Leave unfamiliar edits or versions in place for manual review.
3. Only for a recognized stale clone, after approval, run

   ```sh
   python3 desktop/sidebar/refresh.py "$home" --apply
   python3 desktop/sidebar/refresh.py "$home"
   ```

   Save the printed undo command. The tool rebuilds from stock and the preview patch,
   changes only recognized old copies of `agents.js` and `associations.js` in a private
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
in `~/.local/bin`, bubblewrap, Xvfb, xdpyinfo, xdotool, software GL) plus ImageMagick 7.
Supply a new screenshot directory.

```sh
cargo build --locked -p rig-pages
python3 desktop/sidebar/restart.py target/debug/rig-pages sidebar-shots
```

The command delegates to `desktop/native-smoke.py --restart BINARY SHOTS`. The shared
launcher runs the test with a private home, network namespace and virtual display.
It keeps completed screenshots even on failure or the 100-second timeout. It uses
the real app and native clients without accounts. The test-only `legacy.patch`
recreates the known clone in that home. The test compares both lists across
window exits and relaunches, including an ordinary Codex with the same space
name and a shell left by Ctrl+D. Inspect the four PNGs for labels and badges.
The automatic tint checks assume the fixture's default light layout at 1280×768.
