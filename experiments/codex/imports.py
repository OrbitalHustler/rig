"""Can two active imports in one checkout wait independently across a lost receipt?"""

import json
import sqlite3
import subprocess
import uuid
from contextlib import ExitStack, closing

from lab import message, private, seeded, until, users
from together import BIN, core, setup


def run(lab):
    profile, client = setup(lab)
    database = profile / "pages.sqlite"
    first, second = (seeded(lab, client) for _ in range(2))
    cut, gate = lab.root / "cut.so", lab.root / "armed"
    subprocess.run(["cc", "-shared", "-fPIC", "desktop/cut-receipt.c", "-o", cut], check=True)
    wait = ["wait", "--in", "1h"]
    task = [*wait, "--request-id", str(uuid.uuid4())]

    def rows(sql):
        with closing(sqlite3.connect(database)) as db:
            return db.execute(sql).fetchall()

    def launch(thread, *args, cwd=lab.cwd, **env):
        identity = dict(lab.env, CODEX_THREAD_ID=thread, CODEX_SESSION_ID=thread)
        return subprocess.Popen(
            [BIN / "rig", "conversation", *args, "--profile", profile],
            cwd=cwd, env=identity | env, stdout=subprocess.PIPE,
        )

    def result(proc, status, *, catching_up=False):
        with proc:
            try:
                out = proc.communicate(timeout=8)[0]
            finally:
                if proc.poll() is None:
                    proc.kill()
            if catching_up and proc.returncode == 1 and json.loads(out)["error"].startswith(
                "Rig cannot confirm your current turn."
            ):
                return None
            assert proc.returncode == status, (proc.returncode, out)
            return json.loads(out)

    with ExitStack() as active:
        with core(profile, dict(lab.env, LD_PRELOAD=str(cut), CUT_RECEIPT=str(gate))):
            for i, thread in enumerate((first, second), 1):
                selection = dict(root=str(lab.home), id=thread, cwd=str(lab.cwd))
                request = dict(action="link", selection=selection)
                link = dict(id=i, op="conversation", page=None, request=request)
                reply = subprocess.check_output(
                    [BIN / "rig-core", "bridge", database], env=lab.env, timeout=10,
                    input=json.dumps(link) + "\n", text=True,
                )
                assert json.loads(reply)["value"]["message"].startswith("Conversation linked")

            # A valid binding in a stale shell does not prove a running turn.
            assert "error" in result(launch(first, *wait), 1)
            gates = {}
            for thread in (first, second):
                gates[thread] = lab.hold()
                active.callback(gates[thread].set)
                client.call("turn/start", threadId=thread, effort="low", **message("work"))
                until(lab.plan.empty)
            until(lambda: len(rows("SELECT 1 FROM see WHERE phase LIKE '%Running%'")) == 2)
            other = lab.root / "other"
            (other / ".codex").mkdir(parents=True)
            for changes in (dict(CODEX_SESSION_ID=second), dict(cwd=other), dict(HOME=str(other))):
                assert "error" in result(launch(first, *wait, **changes), 1)

            grant = profile / ".control/write"
            grant.chmod(0o400)
            try:
                denied = result(launch(first, *wait), 1)
                assert denied["outcome"] == "notDispatched" and "allow this command once" in denied["error"], denied
            finally:
                grant.chmod(0o600)
            assert not rows("SELECT 1 FROM team_wait")
            assert not list(lab.cwd.glob(".rig-*"))

            other_wait = result(launch(second, *wait), 0)
            assert other_wait["waiting"]
            gate.write_text('"kind":"team"')
            lost = launch(first, *task)
            until(lambda: not gate.exists())
        unknown = result(lost, 2)
        assert unknown["outcome"] == "unknown" and unknown["requestId"] == task[-1]
        assert "--profile" in unknown["error"]
        with core(profile, lab.env):
            saved = result(launch(first, *task), 0)
            assert saved["waiting"] and saved["requestId"] == task[-1]
            assert "error" in result(launch(second, *task), 1)
            for thread, expected in ((first, saved), (second, other_wait)):
                own = until(lambda: result(launch(thread, "read"), 0, catching_up=True))
                assert own["lastWait"] == expected
            assert len(rows("SELECT 1 FROM team_wait")) == 2
            # A transcript lookup must leave a ready timer for the pilot's own read.
            timer = result(launch(first, "wait", "--in", "1s"), 0)
            assert timer["waiting"]
            until(lambda: rows("SELECT 1 FROM team_wait WHERE caller=1 AND ready IS NOT NULL"))
            counts = "SELECT (SELECT count(*) FROM team_request), (SELECT count(*) FROM team_look)"
            before = rows(counts)
            history = result(launch(first, "read", "2"), 0)
            assert history["threadId"] == second and "requestId" not in history and "waiting" not in history
            assert rows(counts) == before
            own = result(launch(first, "read"), 0)
            assert own["notice"]["reason"] == "Deadline" and own["lastWait"] == timer

            # End the first turn and follow the command advertised in its wake.
            assert result(launch(first, "wait", "--in", "1s"), 0)["waiting"]
            gates[first].set()
            until(lambda: len(client.turns(first)) == 3, 12)
            wake = users(client.turns(first)[-1])[0]["content"][0]["text"]
            assert "rig conversation read NUMBER" in wake and "--profile DIR" in wake
            assert result(launch(first, "read", "2"), 0)["threadId"] == second
            assert not list(lab.cwd.glob(".rig-*"))
    print("Two imports, independent waits and reads, rejected stale identities and denied write, exact replay.")


if __name__ == "__main__":
    with private() as lab:
        run(lab)
