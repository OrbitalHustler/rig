"""Can a sandboxed pilot add a pilot, then get one report across two Core kills?

Use private Codex conversations with local scripted replies. The middle pilot
waits for its child. The director never waits. Both should get one turn.
"""
import json
import shlex
import sqlite3
import subprocess
import uuid
from contextlib import closing

from lab import message, private, until, users
from together import BIN, core, setup


def run(lab):
    profile, client = setup(lab)
    rig = str(BIN / "rig")

    def rows(sql):
        with closing(sqlite3.connect(profile / "pages.sqlite")) as db:
            return db.execute(sql).fetchall()

    director_id = str(uuid.uuid4())

    def add(thread, name, number):
        key = str(uuid.uuid4())
        command = shlex.join([rig, "conversation", "add", "--name", name,
                              "--why", "Measure the frame", "--request-id", key])
        client.call("thread/resume", threadId=thread, excludeTurns=True)
        lab.plan.put(dict(cmd=f"{command} && {command}", login=False, yield_time_ms=15000))
        if number == 2:
            collision = command.replace(key, director_id)
            lab.plan.put(dict(cmd=collision, login=False, yield_time_ms=15000))
        else:
            wait = shlex.join([rig, "conversation", "wait", "3", "--in", "1h"])
            lab.plan.put(dict(cmd=wait, login=False, yield_time_ms=15000))
        lab.plan.put("Assigned")
        client.call("turn/start", threadId=thread, effort="low", **message("Assign " + name))
        until(lambda: (turns := client.turns(thread)) and turns[0]["status"] == "completed", 25)
        commands = [i for i in client.turns(thread)[0]["items"] if i["type"] == "commandExecution"]
        assert [c["exitCode"] for c in commands] == [0, int(number == 2)], commands
        first, replay = map(json.loads, commands[0]["aggregatedOutput"].splitlines())
        assert first == replay and first["id"] == key
        assert first["number"] == number and first["pilot"] == number - 1
        second = json.loads(commands[1]["aggregatedOutput"])
        if number == 2:
            assert second["outcome"] == "notDispatched", second
            assert create(director_id, "Director")["threadId"] == thread
            assert create(key, name, 1)["outcome"] == "notDispatched"
        else:
            assert second["waiting"]
        return first["threadId"]

    def create(key, name, status=0):
        proc = subprocess.run(
            [rig, "conversation", "create", "--profile", profile, "--request-id", key,
             "--name", name], env=lab.env, stdout=subprocess.PIPE, timeout=15,
        )
        assert proc.returncode == status, proc.stdout
        return json.loads(proc.stdout)

    with core(profile, lab.env):
        director = create(director_id, "Director")["threadId"]
        pilot = add(director, "Rendering", 2)
        leaf = add(pilot, "Trace", 3)
        assert rows("SELECT number,pilot FROM conversations ORDER BY number") == [
            (1, None), (2, 1), (3, 2)]
        assert rows("SELECT caller FROM team_wait") == [(2,)]
        client.call("thread/resume", threadId=leaf, excludeTurns=True)
        gate = lab.hold()
        client.call("turn/start", threadId=leaf, effort="low", **message("Trace"))
        until(lambda: rows("SELECT 1 FROM see WHERE phase LIKE '%Running%'") and lab.plan.empty())
    gate.set()
    until(lambda: (turns := client.turns(leaf)) and turns[0]["status"] == "completed")
    lab.plan.put("Measured")
    lab.plan.put("Received")
    with core(profile, lab.env):
        until(lambda: rows("SELECT count(*) FROM attempt WHERE evidence='read'") == [(2,)], 20)
        for thread, result in [(pilot, "Trace"), (director, "Rendering")]:
            wake = users(client.turns(thread)[1])[0]["content"][0]["text"]
            assert wake.count(result + " · Finished") == 1, wake
        assert rows("SELECT caller FROM team_wait") == []
    with core(profile, lab.env):
        # Check after See has processed new work on the reopened profile.
        turn = client.call("turn/start", threadId=director, effort="low", **message("Next task"))
        until(lambda: rows("SELECT turn FROM see JOIN conversations USING(rig) "
                           "WHERE number=1 AND phase LIKE '%Completed%'") == [(turn["turn"]["id"],)])
        assert [len(client.turns(t)) for t in (director, pilot, leaf)] == [3, 2, 1]
        assert rows("SELECT count(*) FROM attempt") == [(2,)]
    print("Three levels, two replayed adds, one wait, one report per pilot across two Core kills.")


if __name__ == "__main__":
    with private() as lab:
        run(lab)
