"""Stage private release copies with a checkpoint before executor startup."""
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
for name in ("A", "B", "hung"):
    tree = launcher["RELEASES"] / name
    for item in (*launcher["PROGRAMS"].values(), *launcher["DESKTOP"], "target/desktop/index.html"):
        path = tree / item
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch(mode=0o700)
    (tree / "schema").write_text("6\n")
    # Leave the CLI stub empty so supervision must start the core directly.
    shutil.copy("/rig", tree / "rig")
    shutil.copy("/rig-core", tree / "rig-core")
    core = tree / launcher["CORE"]
    core.write_text(f"""#!/usr/bin/python3 -I
import os, sys, time
from pathlib import Path
if Path("/tmp/pause-{name}").exists():
    Path("/tmp/entered").write_text(str(os.getpid()))
    while Path("/tmp/pause-{name}").exists():
        time.sleep(.02)
os.execv("{tree}/rig-core", sys.argv)
""")
    core.chmod(0o700)
