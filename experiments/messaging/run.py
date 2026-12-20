"""Private Linux fixture. No fallback to the host environment."""
from pathlib import Path
import subprocess

here = Path(__file__).resolve().parent
package = (Path.home() / ".local/bin/codex").resolve(strict=True).parents[1]
assert (package / "codex-package.json").is_file()
subprocess.run(
    [
        "/usr/bin/bwrap", "--unshare-all", "--die-with-parent",
        "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc", "/etc",
        "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
        "--symlink", "usr/lib", "/lib64", "--proc", "/proc", "--dev", "/dev",
        "--tmpfs", "/tmp", "--tmpfs", "/fixture", "--dir", "/fixture/work",
        "--ro-bind", package, "/package", "--ro-bind", here, "/probe",
        "--chdir", "/fixture/work", "node", "/probe/codex.mjs",
    ],
    env=dict(
        HOME="/fixture", PATH="/package/bin:/usr/bin", USER="fixture",
        SHELL="/bin/bash", TERM="xterm-256color", LANG="C.UTF-8",
        RIG_FIXTURE="messaging",
    ),
    check=True,
    timeout=90,
)
