"""Can a real pilot end a turn and get both workers' results across two Core kills?

Only the disposable Codex talks to the scripted local model. The one command
approved by the harness creates the two workers and sends their assignments.
The pilot calls wait and read under ordinary workspace permissions.
"""

import json
import os
import shlex
import socket
import sqlite3
import subprocess
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from lab import message, private, until, users

BIN = Path(os.environ.get("CARGO_TARGET_DIR", "target")).resolve() / "debug"


@contextmanager
def core(profile, env, binaries=BIN):
    stat = profile.stat()
    address = f"\0rig-read-{stat.st_dev}-{stat.st_ino}"
    with subprocess.Popen([binaries / "rig-core", "serve", "--profile", profile], env=env) as process:
        def ready():
            assert process.poll() is None
            with socket.socket(socket.AF_UNIX) as peer:
                return peer.connect_ex(address) == 0

        try:
            until(ready)
            yield
        finally:
            process.kill()
            process.wait(5)


def setup(lab):
    profile = lab.root / "rig"
    profile.mkdir()
    (lab.root / ".codex").symlink_to(lab.home)
    control = lab.home / "app-server-control"
    control.mkdir(exist_ok=True)
    (control / "app-server-control.sock").symlink_to(lab.socket)
    return profile, lab.start()


def run(lab):
    profile, c = setup(lab)

    def rows(sql):
        db = sqlite3.connect(profile / "pages.sqlite")
        try:
            return db.execute(sql).fetchall()
        finally:
            db.close()

    def tool(cmd, **options):
        lab.plan.put(dict(cmd=cmd, login=False, yield_time_ms=15000, **options))

    def key():
        return str(uuid.uuid4())

    with core(profile, lab.env):
        rig = [str(BIN / "rig"), "conversation"]
        info = json.loads(subprocess.check_output(
            [*rig, "create", "--profile", profile, "--request-id", key(), "--name", "Pilot"],
            env=lab.env, timeout=10,
        ))
        pilot = info["threadId"]
        c.call("thread/resume", threadId=pilot, excludeTurns=True)
        commands = []
        for number, name in [(2, "Build"), (3, "Checks")]:
            commands.append(shlex.join([*rig, "create", "--profile", str(profile),
                                        "--request-id", key(), "--name", name]))
            send = shlex.join([*rig, "send", str(number), "--profile", str(profile),
                               "--why", "Check the build", "--request-id", key()])
            commands.append(f"echo {name} | {send}")

        # The pilot's next model response must follow both workers' first
        # responses, independently of how the three processes are scheduled.
        gate = profile / "conversations" / info["id"] / "start"
        os.mkfifo(gate)
        why = "Start the two disposable workers?"
        tool(" && ".join([*commands, "read -r result < start"]),
             sandbox_permissions="require_escalated", justification=why)
        workers = [lab.hold(), lab.hold()]
        tool(shlex.join([*rig, "wait", "2", "3", "--in", "1h"]))
        lab.plan.put("Sleeping")
        c.call("turn/start", threadId=pilot, effort="low", **message("Start and wait", key()))
        request = c.wait("item/commandExecution/requestApproval", pilot)
        assert request["params"]["reason"] == why
        c.send(id=request["id"], result={"decision": "accept"})
        until(lambda: len(rows("SELECT 1 FROM see WHERE phase LIKE '%Running%'")) == 3, 10)
        threads = rows("SELECT session FROM conversations WHERE number IN (2,3)")
        assert len(threads) == 2
        fd = os.open(gate, os.O_RDWR | os.O_NONBLOCK)
        try:
            os.write(fd, b"ok\n")
            until(lambda: rows("SELECT 1 FROM team_wait"), 10)
            until(lambda: c.turns(pilot)[0]["status"] == "completed")
        finally:
            os.close(fd)

    for event in workers:
        event.set()
    until(lambda: all(c.turns(t)[-1]["status"] == "completed" for (t,) in threads))
    for number in ("2", "3"):
        tool(shlex.join([*rig, "read", number]))
    lab.plan.put("Both checked.")
    with core(profile, lab.env):
        until(lambda: len(c.turns(pilot)) >= 2 and c.turns(pilot)[1]["status"] == "completed", 18)
        turn = c.turns(pilot)[1]
        wake = users(turn)[0]["content"][0]["text"]
        assert all(name + " · Finished" in wake for name in ("Build", "Checks")), wake
        assert wake.count("ACK") == 2
        reads = [i for i in turn["items"] if i["type"] == "commandExecution"]
        assert len(reads) == 2 and all(i["exitCode"] == 0 and "ACK" in i["aggregatedOutput"] for i in reads)
        until(lambda: not rows("SELECT 1 FROM team_wait"), 14)
    with core(profile, lab.env):
        time.sleep(0.6)
        assert len(c.turns(pilot)) == 2
        assert rows("SELECT COUNT(*) FROM attempt WHERE rig=(SELECT rig FROM conversations WHERE number=1)") == [(1,)]
    print("Two workers, one wake with both results, two successful reads and no duplicate after restart.")


if __name__ == "__main__":
    with private() as lab:
        run(lab)
