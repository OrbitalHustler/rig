"""Does a plain terminal wake a sleeping chat once and respect the same holds as a pilot?

Run after cargo build --bins. Only a private Codex with a local scripted model
receives input. The Core fixture kills its process on leaving each block.
"""
from contextlib import closing
import json
import sqlite3
import subprocess
import tempfile
import uuid

from lab import message, private, until, users
from together import BIN, core, setup


def run(lab):
    profile, codex = setup(lab)
    database = profile / "pages.sqlite"

    def cli(*args, stdin=None, code=0):
        verb, *tail = args
        command = [BIN / "rig", "conversation", verb]
        location = ["--profile", profile]
        p = subprocess.run(
            command + (location + tail if verb == "create" else tail + location), cwd=profile,
            env=lab.env, input=stdin, text=True, capture_output=True, timeout=12,
        )
        assert p.returncode == code, (p.returncode, p.stdout, p.stderr)
        return json.loads(p.stdout)

    def observed(part, field="phase"):
        with closing(sqlite3.connect(database)) as db:
            return part in (db.execute(f"SELECT {field} FROM see").fetchone()[0] or "")

    def status():
        return cli("status", "1")

    def occurrences(marker):
        return [i["content"][0]["text"] for t in codex.turns(thread) for i in users(t)
                if marker in i["content"][0]["text"]]

    def submit(label, *reasons, pipe=False):
        key = str(uuid.uuid4())
        words = "Check " + label + ".\n"
        args = ("send", who, "--client-id", key)
        why = ("--why", "Verify the sender") if pipe else ()
        receipt = cli(*args, *why, stdin=words) if pipe else cli(*args, words)
        assert receipt["accepted"] and receipt["delivery"] == "waiting", receipt
        assert receipt["reason"] in reasons, (label, receipt)
        assert cli(*args, *why, words) == receipt
        assert cli(*args, "changed", code=1)["outcome"] == "notDispatched"
        if "ready to send" not in reasons:
            assert {"clientId": key, "delivery": "waiting"} in status()["terminalMessages"]
            assert not occurrences(words)

        def verify():
            until(lambda: {"clientId": key, "delivery": "read"} in status()["terminalMessages"], 15)
            until(lambda: codex.turns(thread)[-1]["status"] == "completed")
            assert cli(*args, *why, words) == receipt
            [text] = occurrences(words)
            assert text.startswith("From Terminal · ") and text.count(words) == 1, text
            assert ("Verify the sender" in text) == pipe
            assert not status()["queue"]
            print("PASS", label, receipt["reason"], "one read")
        return verify

    def start(text):
        return codex.call("turn/start", threadId=thread, effort="low", **message(text))["turn"]["id"]

    def busy(text):
        gate = lab.hold()
        turn = start(text)
        until(lab.plan.empty)
        until(lambda: observed("Running"))
        return gate, turn

    with core(profile, lab.env):
        target = cli("create", "--request-id", str(uuid.uuid4()), "--name", "Terminal")
        who, thread = target["id"], target["threadId"]
        codex.call("thread/resume", threadId=thread, excludeTurns=True)
        start("Begin")
        until(lambda: observed("Completed"))
        assert status()["status"]["type"] == "idle"
        submit("loaded", "ready to send", pipe=True)()
        gate, _ = busy("Hold")
        verify = submit("busy", "busy")
        gate.set()
        verify()

        gate, turn = busy("Interrupt")
        codex.call("turn/interrupt", threadId=thread, turnId=turn)
        gate.set()
        until(lambda: observed("Interrupted"))
        verify = submit("stopped", "stopped by the user")
        start("Continue")
        verify()

        gate = lab.hold()
        codex.call("thread/goal/set", threadId=thread, origin="user", status="active",
                   objective="Return the acknowledgement.")
        until(lab.plan.empty)
        until(lambda: observed("Active", "goal"))
        verify = submit("goal", "its goal is active")
        codex.call("thread/goal/set", threadId=thread, origin="user", status="paused")
        gate.set()
        verify()
        codex.call("thread/goal/clear", threadId=thread)

    # Seed the Pause wakes preference only while this disposable Core is down.
    def pause(enabled):
        with closing(sqlite3.connect(database)) as db, db:
            db.execute("UPDATE team_control SET paused=?", (enabled,))

    pause(True)
    with core(profile, lab.env):
        verify = submit("paused", "wakes are paused")
    pause(False)
    with core(profile, lab.env):
        verify()
        gate, _ = busy("Finish after Core dies")
        verify = submit("restart", "busy")
    gate.set()
    until(lambda: codex.turns(thread)[-1]["status"] == "completed")
    assert not occurrences("Check restart.")
    with core(profile, lab.env):
        verify()

    lab.stop()
    codex = lab.start()
    with core(profile, lab.env):
        assert status()["status"]["type"] == "notLoaded"
        # The first observation can still be in flight as Core starts.
        submit("unloaded", "ready to send", "checking the conversation")()
        assert len(status()["terminalMessages"]) == 7
        assert sum("From Terminal · " in i["content"][0]["text"] for t in codex.turns(thread)
                   for i in users(t)) == 7


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="rig-send-") as root, private(root) as lab:
        run(lab)
