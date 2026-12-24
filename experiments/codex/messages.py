"""Does an immediate assignment survive a Core kill and return all news in one turn?

All identities and data belong to a private Codex and a scripted local model.
Drive the CLI while the corresponding turns are open. The workflow test runs
these commands inside the agent's actual shell as well.
"""
import json
import sqlite3
import subprocess
import uuid
from contextlib import closing

from lab import message, private, until, users
from together import BIN, core, setup


def run(lab):
    profile, codex = setup(lab)

    def rows(query):
        with closing(sqlite3.connect(profile / "pages.sqlite")) as db:
            return db.execute(query).fetchall()

    def ask(actor, *args, key=None):
        env = lab.env
        folder = profile
        if actor:
            thread = actor["threadId"]
            env = dict(env, CODEX_THREAD_ID=thread, CODEX_SESSION_ID=thread)
            folder = profile / "conversations" / actor["id"]
        result = subprocess.run(
            [BIN / "rig", "conversation", *args, "--request-id", key or str(uuid.uuid4())],
            cwd=folder, env=env, stdout=subprocess.PIPE, timeout=10,
        )
        assert result.returncode == 0, result.stdout
        return json.loads(result.stdout)

    def working(number):
        until(lambda: rows(f"""SELECT 1 FROM see JOIN conversations USING (rig)
            WHERE number={number} AND phase LIKE '%Running%'"""))

    with core(profile, lab.env):
        pilot = ask(None, "create", "--profile", profile)
        lead = pilot["threadId"]
        codex.call("thread/resume", threadId=lead, excludeTurns=True)
        release_lead = lab.hold()
        codex.call("turn/start", threadId=lead, effort="low", **message("Investigate"))
        working(1)
        worker = ask(pilot, "add", "--name", "Rendering", "--why", "Measure the frame")
        release_worker = lab.hold()
        job = ("send", "2", "Measure the scene", "--why", "Compare frame times")
        request = str(uuid.uuid4())
        receipt = ask(pilot, *job, key=request)
        assert receipt["accepted"] and receipt["delivery"] == "waiting"
        assert ask(pilot, "wait", "2")["waiting"]
        working(2)
        assert rows("SELECT notice FROM team_wait") == [(None,)]
        assert ask(pilot, *job, key=request) == receipt
        for text in ("First note", "Second note"):
            ask(worker, "send", "up", text, "--why", "Report timings")
        ask(worker, "send", "user", "Check the trace", "--why", "Confirm device")
        release_worker.set()
        until(lambda: rows("SELECT 1 FROM team_stop WHERE pilot=1"))
        assert len(codex.turns(lead)) == 1

    # Core was killed by the context manager. Codex is still running.
    with core(profile, lab.env):
        lab.plan.put("Got the timings")
        release_lead.set()
        until(lambda: rows("SELECT count(*) FROM attempt WHERE evidence='read'") == [(2,)], 12)
        until(lambda: codex.turns(lead)[-1]["status"] == "completed")
        assert len(codex.turns(lead)) == 2
        item, = users(codex.turns(lead)[1])
        text = item["content"][0]["text"]
        assert text.index("First note") < text.index("Second note") < text.index("Finished")
        assert text.count("Rig wake") == 1
        assert rows("SELECT sender,recipient,delivery FROM mail_status ORDER BY id") == [
            (1, 2, "read"), (2, 1, "read"), (2, 1, "read"), (2, None, "waiting")
        ]
        assert rows("SELECT count(*) FROM attempt") == [(2,)]
        assert rows("SELECT caller FROM team_wait") == []
        assert len(codex.turns(worker["threadId"])) == 1
        print("PASS One assignment. Two notes and one report in one wake. Personal message still open.")


if __name__ == "__main__":
    with private() as lab:
        run(lab)
