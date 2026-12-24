"""0.2. Does a private managed turn outlive Core, and do running tools drain on service stop?"""

import json
import os
import signal
import subprocess as sp
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from lab import message, private, until
from shutdown import active

BIN = Path(__file__).resolve().parents[2] / "target/debug"


def prepare(lab):
    # The real adapter uses HOME/.codex and HOME/.local/bin/codex. Record only
    # units that actually execute this fixture. Never pass login data to Codex.
    (lab.root / ".codex").symlink_to(lab.home)
    lab.configure()
    lab.socket = lab.home / "app-server-control/app-server-control.sock"
    cli = lab.root / ".local/bin/codex"
    cli.parent.mkdir(parents=True)
    cli.write_text(f"""#!/usr/bin/python3 -I
import os, resource, sys
from pathlib import Path
unit = Path("/proc/self/cgroup").read_text().strip().split("/")[-1]
assert unit.startswith("rig-codex-")
assert Path.cwd() == Path({str(lab.home)!r})
assert os.environ["HOME"] == {str(lab.root)!r} and os.environ["CODEX_HOME"] == {str(lab.home)!r}
excluded = "HC_SCOPE HC_TERMINAL_ID HC_TERMINAL_SOCKET HERDR_PANE_ID OSC7577_TOKEN RIG_PROFILE_DIR RIG_PROFILE"
assert set(os.environ).isdisjoint(excluded.split())
Path(unit).touch()
os.nice(19)
resource.setrlimit(resource.RLIMIT_AS, (2**31, 2**31))
os.execve({lab.codex!r}, [{lab.codex!r}, *sys.argv[1:]], {lab.env!r})
""")
    cli.chmod(0o700)


def probe(lab):
    profile = lab.root / "profile"
    profile.mkdir()
    bus = {k: os.environ[k] for k in ("XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS") if k in os.environ}

    def bridge(**op):
        result = sp.check_output(
            [BIN / "rig-core", "bridge", profile / "pages.sqlite"],
            input=json.dumps(dict(id=1, **op)) + "\n",
            env=dict(
                lab.env,
                **bus,
                HC_TERMINAL_ID="fixture",
                RIG_PROFILE_DIR=str(profile),
                RIG_PROFILE="fixture",
            ),
            text=True,
            timeout=15,
        )
        return json.loads(result)["value"]

    args = ["--profile", profile]

    def ready():
        result = sp.run([BIN / "rig", "core", "status", *args], env=lab.env, capture_output=True, timeout=2)
        return result.returncode == 0 and json.loads(result.stdout)["pid"] == core.pid

    core = sp.Popen([BIN / "rig-core", "serve", *args, "--trial"], env=lab.env)
    try:
        until(ready)
        sp.run([BIN / "rig", "page", "create", *args], env=lab.env, input=b"", capture_output=True, check=True, timeout=5)
        with ThreadPoolExecutor(max_workers=2) as pool:
            requests = [
                pool.submit(bridge, op="conversation", page=1, request=dict(action="browse")) for _ in range(2)
            ]
            assert all("candidates" in request.result() for request in requests)
    finally:
        core.terminate()
        core.wait(timeout=6)
    pid = json.loads((lab.home / "app-server-daemon/daemon.pid").read_text())["pid"]
    unit = Path(f"/proc/{pid}/cgroup").read_text().strip().split("/")[-1]
    assert unit.startswith("rig-codex-") and (lab.home / unit).is_file()
    client = lab.client()

    for sig in (signal.SIGTERM, signal.SIGKILL):
        core = sp.Popen([BIN / "rig-core", "serve", *args], env=lab.env)
        try:
            until(ready)
            gate, marker = active(lab, client)
            try:
                core.send_signal(sig)
                assert core.wait(6) == (0 if sig == signal.SIGTERM else -signal.SIGKILL)
            finally:
                gate.set()
            thread = marker["thread"]
            end = client.wait("turn/completed", thread)["params"]["turn"]
            assert end["id"] == marker["turn"] and end["status"] == "completed"
            assert client.turns(thread)[-1]["items"][-1]["text"] == "ACK"
        finally:
            if core.poll() is None:
                core.kill()
                core.wait()

    # A completed model turn alone cannot tell us whether the tool was killed.
    lab.plan.put(dict(cmd="touch started && sleep 1 && touch finished"))
    turn = client.call("turn/start", threadId=thread, effort="low", **message("tool"))["turn"]["id"]
    until((lab.cwd / "started").exists)
    assert not (lab.cwd / "finished").exists()
    sp.run(["systemctl", "--user", "stop", unit], check=True, timeout=10)
    assert (lab.cwd / "finished").exists()
    lab.stop()
    lab.socket = lab.root / "private.sock"
    last = lab.start().turns(thread)[-1]
    assert last["id"] == turn and last["status"] == "completed"
    print("PASS concurrent cold opens, Core quit, Core kill and Codex tool drain")


root = Path(os.environ["RIG_LIFETIME_FIXTURE"])
assert (
    root.parent == BIN.parents[1] / "artifacts"
    and root.name.startswith("rig-cx-")
    and not any(root.iterdir())
)
with private(root) as lab:
    prepare(lab)
    probe(lab)
