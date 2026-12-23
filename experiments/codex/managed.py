"""Q5. Does the private managed daemon stop immediately or drain the current turn?"""

import json
import os
import subprocess
from threading import Timer

from lab import private
from shutdown import active, inspect

if os.environ.get("RIG_PROBE") != "managed" or os.getcwd() != "/test":
    raise SystemExit("Use ./experiments/codex/run managed for private PID, home and network namespaces")


def daemon(lab, verb):
    result = subprocess.run(
        [lab.codex, "app-server", "daemon", verb],
        env=lab.env,
        cwd=lab.cwd,
        capture_output=True,
        check=True,
        timeout=50,
    )
    receipt = json.loads(result.stdout)
    assert receipt["socketPath"] == str(lab.socket)
    return receipt


for delay in (0.5, 1, 2):
    with private() as lab:
        lab.configure()
        lab.socket = lab.home / "app-server-control/app-server-control.sock"
        assert daemon(lab, "start")["status"] == "started"
        gate, marker = active(lab, lab.client())
        Timer(delay, gate.set).start()
        assert daemon(lab, "stop")["status"] == "stopped"
        assert gate.is_set()
        lab.stop()
        lab.socket = lab.root / "private.sock"
        inspect(lab.start(), marker, f"daemon stop, held {delay}s")
