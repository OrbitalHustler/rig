# Local launcher and manual recovery

For the Linux personal beta, use a trusted, case-sensitive local filesystem and Python 3.10+ at /usr/bin/python3. Wait for #22's external profile handling before real use. This bootstrap ships no release.

Run `./deploy/install.py` once from the source tree as the intended user. It installs under `~/.local` and writes `applications/dev.rig.Rig.desktop` under XDG_DATA_HOME (default `~/.local/share`). The KDE entry uses an absolute command and a copied icon. Use absolute paths or an existing PATH containing `~/.local/bin`. No shell or desktop settings change. Use ordinary absolute home paths, including spaces. The installer rejects characters that would need special menu escaping.

| Command under ~/.local/bin | Purpose |
| --- | --- |
| `Rig` | Open desktop, also used by KDE |
| `rig` | CLI, retaining the caller's working directory |
| `rig-pages` | Stable helper path for future Herdr sidebar queries |
| `rig-deploy` | Independent launcher and recovery program, also the target of the three relative links above |

Use one installer at a time with stable, trusted parent directories. Retry the same installer after interruption. It accepts identical files and refuses conflicts. Changes to the bootstrap itself require separate deliberate maintenance. Never reinstall it during a release switch.

## When the selected version fails

Run `~/.local/bin/rig-deploy status`. It lists retained IDs, shows the selected ID when readable and exits nonzero for missing or invalid selection or required paths. Health remains unknown even when layout checks pass. A binary can still fail at startup.

Close the old desktop normally. Choose a previously working ID compatible with the current database. Run `~/.local/bin/rig-deploy restore ID` with that ID, then check status again, including after a lost acknowledgment. Launch Rig again. Restore never invokes the product, restarts processes or reverts data. A failed target check leaves the selection alone. An already running desktop can keep its profile lock.

## Contract for staging and health checks

Under `~/.local/opt/rig`, reserve `rig.png` for the menu and `active` for one ASCII release ID followed by LF. Use 1 to 128 characters, starting with an ASCII letter or digit and continuing with letters, digits, dots, underscores or hyphens. The [launcher](../deploy/rig-deploy) checks required paths and executable permissions. Each immutable `releases/ID/` contains the following real files and complete directories.

```text
node_modules/electron/dist/    entire distribution including executable electron
desktop/                       main.cjs core.cjs preload.cjs profile.cjs rig.png
target/desktop/                index.html and built renderer assets
target/debug/                  executable rig and rig-pages
```

For #26 build from local main in separate staging. Publish a complete self-contained tree without links under a fresh ID, then use the same restore command to select it. Serialize selection writers. Atomic replacement covers process interruption on a local filesystem. Power loss durability is outside this contract. Keep every published directory unchanged, including failed versions. Workers and Herdr restore commands may retain absolute paths indefinitely. Retention alone does not guarantee a newer core can focus an older terminal whose recorded helper command differs. Each new invocation reads one selection and executes absolute paths within that tree. Desktop owns profile resolution and sibling lookup.

For #27 verify the specific release independently before recording health. Coordinate automatic rollback with manual selection and verify database compatibility first.

Run `python3 deploy/test_launcher.py` for the disposable home scenarios. With desktop-file-utils installed this also validates the menu file.
