"""Stage two private release copies for the wake handoff."""
import os
from pathlib import Path
import runpy
import shutil

if os.environ.get("RIG_FIXTURE") != "messaging" or Path.cwd() != Path("/fixture/work"):
    raise SystemExit("Use run.py")

tool = Path("/fixture/bin/rig-deploy")
tool.parent.mkdir()
shutil.copy("/dispatcher", tool)
launcher = runpy.run_path(str(tool))
for name in ("A", "B"):
    tree = launcher["RELEASES"] / name
    for item in (*launcher["PROGRAMS"].values(), *launcher["DESKTOP"], "target/desktop/index.html"):
        path = tree / item
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch(mode=0o700)
    (tree / "schema").write_text("6\n")
    shutil.copy(tool, tree / "launcher")
    shutil.copy("/rig", tree / launcher["PROGRAMS"]["rig"])
    shutil.copy("/rig-core", tree / launcher["CORE"])
