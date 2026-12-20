"""Private Linux fixture. No fallback to the host environment."""
from pathlib import Path
import os
import subprocess

here = Path(__file__).resolve().parent
package = (Path.home() / ".local/bin/codex").resolve(strict=True).parents[1]
assert (package / "codex-package.json").is_file()
target = Path(os.getenv("CARGO_TARGET_DIR", "target")).resolve()
for mode in ("normal", "drop"):
    subprocess.run(
        [
            "/usr/bin/bwrap", "--unshare-all", "--die-with-parent",
            "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc", "/etc",
            "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
            "--symlink", "usr/lib", "/lib64", "--proc", "/proc", "--dev", "/dev",
            "--tmpfs", "/tmp", "--tmpfs", "/fixture", "--dir", "/fixture/work",
            "--ro-bind", package, "/package",
            "--ro-bind", here.parent / "messaging", "/messaging",
            "--ro-bind", here, "/wake", "--ro-bind", target / "debug/rig", "/rig",
            "--chdir", "/fixture/work", "node", "/wake/probe.mjs", mode,
        ],
        env=dict(
            HOME="/fixture", PATH="/package/bin:/usr/bin", USER="fixture",
            SHELL="/bin/bash", TERM="xterm-256color", LANG="C.UTF-8",
            RIG_FIXTURE="messaging",
        ),
        check=True,
        timeout=90,
    )
