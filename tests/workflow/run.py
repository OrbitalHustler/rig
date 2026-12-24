"""Run only inside disposable Linux namespaces. Export screenshots separately."""
from pathlib import Path
from tempfile import mkdtemp
import subprocess
import sys

if sys.argv[1:]:
    raise SystemExit("Usage: run.py")

repo = Path(__file__).resolve().parents[2]
package = (Path.home() / ".local/bin/codex").resolve(strict=True).parents[1]
if not (package / "codex-package.json").is_file():
    raise SystemExit("Expected standalone Codex package")

artifacts = repo / "artifacts"
artifacts.mkdir(exist_ok=True)
output = mkdtemp(prefix="workflow-", dir=artifacts)
print("Screenshots", output, flush=True)
mounts = []
for entry in ("node_modules", "desktop", "target/desktop", "target/debug/rig",
              "target/debug/rig-core", "tests/workflow"):
    mounts.extend(["--ro-bind", repo / entry, "/app/" + entry.replace("target/debug", "Rig tools/debug")])

subprocess.run(
    [
        "/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session",
        "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc/fonts", "/etc/fonts",
        "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
        "--symlink", "usr/lib", "/lib64", "--proc", "/proc", "--dev", "/dev",
        "--tmpfs", "/tmp", "--tmpfs", "/fixture", "--ro-bind", package, "/package",
        "--symlink", "/package/bin/codex", "/fixture/.local/bin/codex",
        "--bind", output, "/screens", *mounts,
        "--ro-bind", repo / "target/debug/rig-core", "/app/broken/rig-core",
        "--symlink", "/app/Rig tools/debug", "/app/target/debug",
        "--chdir", "/app", "node", "tests/workflow/offline.mjs",
    ],
    env=dict(HOME="/fixture", PATH="/package/bin:/usr/bin", USER="fixture",
             SHELL="/bin/bash", LANG="C.UTF-8", RIG_PROFILE_DIR="/fixture/profile"),
    check=True,
    timeout=90,
)
