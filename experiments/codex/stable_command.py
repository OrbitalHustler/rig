"""Does a chat keep its Rig command when a release changes during sleep or a turn?"""
import io
import json
import re
import runpy
import shutil
import subprocess
import tempfile
import uuid

from lab import Model, message, private, until, users
from together import BIN, core, setup

launcher = runpy.run_path("deploy/rig-deploy")


class Capture(Model):
    def do_POST(self):
        # Only look inside this fixture's request to its scripted model.
        data = self.rfile.read(int(self.headers["Content-Length"]))
        match = re.search(rb"(/[a-zA-Z0-9._/-]+/rig) whoami", data)
        if match:
            self.server.command = match[1].decode()
        self.rfile = io.BytesIO(data)
        super().do_POST()


def select(root, name, source=BIN):
    tree = root / "releases" / name
    for item in (*launcher["DESKTOP"], "target/desktop/index.html", "launcher", launcher["PROGRAMS"]["Rig"]):
        path = tree / item
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch(mode=0o700)
    # Different inodes matter. The CLI authenticates its sibling Core.
    binaries = tree / "target/debug"
    binaries.mkdir()
    for item in ("rig", "rig-core"):
        shutil.copy(source / item, binaries / item)
    (root / "active").write_text(name + "\n")
    return binaries


def run(lab, mode, source=BIN):
    lab.model.RequestHandlerClass = Capture
    profile, client = setup(lab)
    (profile / "pages.sqlite").touch(mode=0o600)
    root = lab.root / ".local/opt/rig"
    alias = lab.root / ".local/bin/rig"
    alias.parent.mkdir(parents=True)
    shutil.copy("deploy/rig-deploy", alias.with_name("rig-deploy"))
    alias.symlink_to("rig-deploy")
    first = BIN if mode == "checkout" else select(root, "A", source)
    rig = BIN / "rig" if mode == "checkout" else alias

    def cli(*args):
        p = subprocess.run([rig, "conversation", *args], env=lab.env, timeout=15, capture_output=True)
        assert p.returncode == 0, (p.stdout, p.stderr)
        return json.loads(p.stdout)

    with core(profile, lab.env, first):
        info = cli("create", "--profile", profile, "--request-id", str(uuid.uuid4()), "--name", "Pilot")
        thread = info["threadId"]
        cwd = profile / "conversations" / info["id"]
        client.call("thread/resume", threadId=thread, excludeTurns=True)

        def turn():
            client.call("turn/start", threadId=thread, effort="low", **message("Continue", str(uuid.uuid4())))

        turn()
        client.wait("turn/completed", thread)
        command = lab.model.command
        if mode == "legacy":
            assert command == str(first / "rig")
            command = str(alias)  # Checked against the actual incoming notice below.
        assert command == str(rig), command
        def tool(cmd, **options):
            lab.plan.put(dict(cmd=cmd, login=False, yield_time_ms=15000, **options))

        probe = command + " whoami"
        reason = "Verify this private pilot through its local Core socket?"
        tool("touch waiting; while ! test -e go; do sleep 0.05; done; " + probe)
        tool(probe, sandbox_permissions="require_escalated", justification=reason)
        tool(f"{command} conversation send user Hello --why Check --request-id {uuid.uuid4()} && "
             f"{command} conversation wait --in 1h --request-id {uuid.uuid4()}")
        lab.plan.put("Sleeping")
        if mode == "running":
            turn()
            until((cwd / "waiting").exists)

    if mode in ("sleeping", "legacy"):
        lab.stop()
        client = lab.start()
    current = BIN if mode == "checkout" else select(root, "B")
    with core(profile, lab.env, current):
        if mode == "sleeping":
            stale = subprocess.run(
                [first / "rig", "whoami"], cwd=cwd, capture_output=True, timeout=5,
                env=dict(lab.env, CODEX_THREAD_ID=thread, CODEX_SESSION_ID=thread),
            )
            assert stale.returncode == 1 and b"~/.local/bin/rig whoami" in stale.stdout, stale
        if mode != "running":
            assert cli("send", info["id"], "Wake", "--client-id", str(uuid.uuid4()),
                       "--profile", profile)["accepted"]
        until((cwd / "waiting").exists, 15)
        if mode in ("sleeping", "legacy"):
            client.call("thread/resume", threadId=thread, excludeTurns=True)
        (cwd / "go").touch()
        request = client.wait("item/commandExecution/requestApproval", thread)
        assert request["params"]["reason"] == reason
        first_tool = next(i for i in client.turns(thread)[1]["items"] if i["type"] == "commandExecution")
        assert json.loads(first_tool["aggregatedOutput"]) == {
            "error": "Rig Core socket access is restricted", "outcome": "notDispatched"
        }
        client.send(id=request["id"], result={"decision": "accept"})
        until(lambda: len(client.turns(thread)) >= 2 and client.turns(thread)[1]["status"] == "completed", 20)
        result = client.turns(thread)[1]
        if mode != "running":
            assert command + " whoami" in users(result)[0]["content"][0]["text"]
        _, check, actions = [i for i in result["items"] if i["type"] == "commandExecution"]
        assert check["exitCode"] == actions["exitCode"] == 0, (check, actions)
        identity = json.loads(check["aggregatedOutput"])
        sent, wait = map(json.loads, actions["aggregatedOutput"].splitlines())
        assert identity["id"] == info["id"] and identity["executable"] == command
        assert sent["accepted"] and wait["waiting"], (sent, wait)
        print("PASS", mode, "whoami, send and wait")


if __name__ == "__main__":
    for mode in ("sleeping", "running", "checkout"):
        with tempfile.TemporaryDirectory(dir=".", prefix=".rig-") as root, private(root) as lab:
            run(lab, mode)
