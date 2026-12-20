"""Offline only. Bubblewrap owns the lifetime of the whole fixture."""
from pathlib import Path
import subprocess

here = Path(__file__).resolve().parent
package = (Path.home() / ".local/bin/codex").resolve(strict=True).parents[1]
if not (package / "codex-package.json").is_file():
    raise SystemExit("Expected standalone Codex package")

subprocess.run(
    [
        "/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib", "/lib64",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/fixture",
        "--ro-bind", package, "/package",
        "--symlink", "/package/bin/codex", "/fixture/.local/bin/codex",
        "--ro-bind", here.parents[1] / "target/debug/rig", "/rig",
        "--ro-bind", here / "offline.mjs", "/offline.mjs",
        "--chdir", "/fixture", "node", "/offline.mjs",
    ],
    env=dict(HOME="/fixture", PATH="/package/bin:/usr/bin", USER="fixture",
             SHELL="/bin/bash", LANG="C.UTF-8"),
    timeout=90,
    check=True,
)
