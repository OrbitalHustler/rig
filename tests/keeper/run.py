"""Private network, synthetic home, no real accounts or workspace."""
from pathlib import Path
import subprocess

here = Path(__file__).resolve().parent
subprocess.run([
    "/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib", "/lib64",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/fixture",
    "--ro-bind", (Path.home() / ".local/bin/codex").resolve(strict=True), "/etc/installed",
    "--ro-bind", here.parents[1] / "desktop/journal-keeper.cjs", "/journal-keeper.cjs",
    "--ro-bind", here / "offline.mjs", "/offline.mjs",
    "--chdir", "/fixture", "/usr/bin/node", "/offline.mjs",
], env=dict(HOME="/fixture", PATH="/usr/bin", LANG="C.UTF-8"),
   stdin=subprocess.DEVNULL, timeout=100, check=True)
