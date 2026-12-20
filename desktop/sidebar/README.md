# Rig sidebar

Rig owns the complete `rig-side` mod here. The starting point was Herdr App
0.1.21’s bundled `mods/sheet-side` JavaScript and metadata, with popup targets
changed to `rig-side` and Rig grouping and badges incorporated. Edit these
files directly. The [private preview](preview.py) copies the runtime files
into a fresh mod directory and supplies its own `source.js`. Keep that
machine-specific file out of Git.

Periodically compare the bundled `sheet-side` sources with this directory,
especially after upgrading Herdr App. Review changes to menus, list behavior
and host APIs. Bring useful changes into Git deliberately and run the native
checks below before adopting them. Leave the bundled mod untouched.

## Profile discovery

On adopted installations, `rig-deploy` generates `source.js` with the absolute
[launcher](../../docs/LAUNCHER.md) path. For example,

```js
export const source = { binary: "/home/example/.local/bin/rig-pages" };
```

Keep the dispatcher link intact. Only the development
preview supplies a second `database` property and a matching build path.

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

## Offline restart test

Use the native smoke prerequisites (standalone Codex, Claude, CCAM, hc and Herdr App
in `~/.local/bin`, bubblewrap, Xvfb, xdpyinfo, xdotool, software GL) plus ImageMagick 7, pgrep and the project Electron distribution.
Supply a new screenshot directory.

```sh
cargo build --locked
python3 desktop/native-smoke.py --sidebar
python3 desktop/sidebar/restart.py target/debug/rig-pages sidebar-shots
```

The preview writes screenshots under `artifacts/`. The restart command delegates to `desktop/native-smoke.py --restart BINARY SHOTS`. The shared
launcher runs the test with a private home, network namespace and virtual display.
It keeps completed screenshots even on failure or the 100-second timeout. It uses
the real app and native clients without accounts. The test compares both lists across
window exits and relaunches, including an ordinary Codex with the same space
name and a shell left by Ctrl+D. The fixture also switches the real dispatcher between two disposable release
trees. With B selected both live clients launched by A retain their badges.
The default control has its own live link. Compare its badge with both lists
after automatic startup and after opening that link again in the running App.
Inspect the PNGs for labels and badges.

Inspect expanded.png and folded.png for saved names, page counts and the leading native status.
Click a page header to fold or reopen its rows. Spaces preserves manual order,
so separate runs of a page fold together. Priority ranks within Pinned and
unpinned agents separately. Unpinned idle agents remain in the native Idle section.
The compact rail still opens individual terminals. Fold choices reset on restart.
The automatic tint checks assume the fixture's default light layout at 1280×768.
