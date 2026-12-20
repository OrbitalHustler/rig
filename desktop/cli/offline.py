"""Run the CLI scenario with private processes, network, home and desktop."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
package = (Path.home() / ".local/bin/codex").resolve(strict=True).parents[1]
if not (package / "codex-package.json").is_file():
    raise SystemExit("Expected standalone Codex package")

(repo / "artifacts").mkdir(exist_ok=True)
shots = tempfile.mkdtemp(prefix="codex-rows-", dir=repo / "artifacts")
print(shots, flush=True)
mounts = ["--bind", shots, "/shots"]
for entry in ("node_modules", "desktop", "target/desktop",
              "target/debug/rig", "target/debug/rig-pages"):
    mounts.extend(["--ro-bind", repo / entry, "/app/" + entry])

subprocess.run(
    [
        "/usr/bin/bwrap", "--unshare-all", "--die-with-parent",
        "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc", "/etc",
        "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
        "--symlink", "usr/lib", "/lib64", "--proc", "/proc", "--dev", "/dev",
        "--tmpfs", "/tmp", "--tmpfs", "/fixture", "--ro-bind", package, "/package",
        "--symlink", "/package/bin/codex", "/fixture/.local/bin/codex",
        *mounts, "--chdir", "/app", "node", "desktop/cli/offline.mjs",
    ],
    env=dict(HOME="/fixture", PATH="/package/bin:/usr/bin", USER="fixture",
             SHELL="/bin/bash", LANG="C.UTF-8", RIG_PROFILE_DIR="/fixture/profile"),
    check=True,
    timeout=90,
)
