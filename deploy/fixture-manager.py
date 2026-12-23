#!/usr/bin/python3 -I
"""Simulate one transient unit per disposable test home, including its stop hook."""
import json
import os
from pathlib import Path
import shlex
import signal
import subprocess
import sys
import time
import uuid
from tempfile import TemporaryDirectory

home = Path.home()
state = home / "service.json"
stop = home / "stop-service"
attempts = home / "attempts"
args = sys.argv[1:]
assert args[0] == "--user" and Path(sys.argv[0]).parent == home / "manager"


def publish(active, pid=0):
    temp = state.with_suffix(".tmp")
    temp.write_text(json.dumps(dict(ActiveState=active, MainPID=pid, Description="Rig " + unit,
                                    Transient="yes", LoadState="loaded")))
    temp.replace(state)


def supervise():
    command = args[args.index("--") + 1:]
    hook, = [a.split("=", 2)[2] for a in args if a.startswith("--property=ExecStopPost=")]
    for attempt in range(3):
        if stop.exists():
            break
        env = dict(os.environ, INVOCATION_ID=uuid.uuid4().hex, RIG_PROFILE_DIR=command[3])
        with attempts.open("a") as log:
            print("started", file=log)
        with subprocess.Popen(command, env=env) as child:
            publish("active", child.pid)
            while child.poll() is None and not stop.exists():
                time.sleep(.02)
            if child.poll() is None:
                child.terminate()
            result = child.wait(timeout=180)
        failure = result not in (0, -signal.SIGTERM)
        subprocess.run(shlex.split(hook), env=dict(env, SERVICE_RESULT="signal" if failure else "success"),
                       check=True, timeout=5)
        if not failure or stop.exists():
            break
        if attempt == 2:
            publish("failed")
            return
        publish("activating")
        deadline = time.monotonic() + 2
        while not stop.exists() and time.monotonic() < deadline:
            time.sleep(.02)
    state.unlink()


if Path(sys.argv[0]).name == "systemd-run":
    if "--wait" in args:
        with TemporaryDirectory(dir=home) as scratch:
            result = subprocess.run(args[args.index("--") + 1:],
                                    env=dict(os.environ, RUNTIME_DIRECTORY=scratch))
            sys.exit(result.returncode)
    unit, = [a.split("=", 1)[1] for a in args if a.startswith("--unit=")]
    assert not state.exists()
    for prop in ("StartLimitIntervalSec=60s", "StartLimitBurst=3", "Restart=on-failure",
                 "RestartSec=2s", "KillMode=mixed", "TimeoutStopSec=180s"):
        assert "--property=" + prop in args
    stop.unlink(missing_ok=True)
    publish("activating")
    if not os.fork():
        # The manager, unlike its short-lived client, inherits no startup lock.
        os.closerange(3, 65536)
        os.setsid()
        with (home / "manager.log").open("ab") as output:
            for fd in range(3):
                os.dup2(output.fileno(), fd)
        supervise()
elif args[1] == "show":
    try:
        fields = json.loads(state.read_text())
    except FileNotFoundError:
        print("LoadState=not-found")
        sys.exit(4)
    for key, value in fields.items():
        print(f"{key}={value}")
elif args[1] == "reset-failed":
    state.unlink()
else:
    assert args[1] == "stop"
    stop.touch()
    while state.exists():
        time.sleep(.02)
