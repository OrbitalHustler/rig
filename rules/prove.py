"""Run with the rig-pages libtest executable and the private Codex lab dependencies."""

import json
import os
import random
import subprocess
import sys
import shutil
import threading
import tempfile
from contextlib import ExitStack
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments/codex"))
from lab import private, seeded, until
from terminal import terminal
from websockets.sync.server import unix_serve
from websockets.exceptions import ConnectionClosed
from contextlib import suppress


class Observer:
    def __init__(self, lab, threads):
        self.lab = lab
        self.threads = threads
        self.proc = None
        self.start()

    def start(self):
        self.rows = {}
        self.peer = None
        self.losses = {}
        self.proc = subprocess.Popen(
            [sys.argv[1], "--ignored", "--nocapture", "listener::proof::private_listener"],
            env=dict(self.lab.env, RIG_TEST_HOME=str(self.lab.home), RIG_TEST_THREADS=",".join(self.threads)),
            cwd=self.lab.cwd, stdout=subprocess.PIPE, text=True,
        )
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.reader.start()

    def read(self):
        for line in self.proc.stdout:
            if "PEER " in line:
                self.peer = int(line.split("PEER ", 1)[1].split()[0])
            if "SNAP " in line:
                row = json.loads(line.split("SNAP ", 1)[1])
                self.rows[row["thread"]] = row
                if row["watch"].startswith("NotWatching"):
                    self.losses.setdefault(row["thread"], []).append(row["watch"])

    def stop(self):
        if self.proc:
            self.proc.kill()
            self.proc.wait(3)
            self.reader.join(1)
            self.proc.stdout.close()
            self.proc = None

    def see(self, t, state, turn=None, goal=None, line=None):
        def matches():
            row = self.rows.get(t)
            if row and row["state"] == state and row["watch"] == "Current" and row["goal"] == goal:
                if line and row["line"] != line:
                    return None
                if turn is None or row["id"] == turn:
                    return row
        try:
            return until(matches, 12 if line else 6)
        except TimeoutError:
            raise AssertionError((t, state, turn, goal, self.rows, self.proc.poll())) from None


def trial(index):
    rng = random.Random(1700 + index)
    with tempfile.TemporaryDirectory(dir=".",prefix=".cx-") as tmp, private(Path(tmp).resolve()) as lab, ExitStack() as stack:
        c = lab.start()
        a, b = seeded(lab, c), seeded(lab, c)
        (lab.root / ".codex").symlink_to(lab.home)
        directory = lab.home / "app-server-control"
        directory.mkdir(exist_ok=True)
        (directory / "app-server-control.sock").symlink_to(lab.socket)
        live, cut = [Observer(lab, [a, b]) for _ in range(2)]
        stack.callback(live.stop)
        stack.callback(cut.stop)

        def agree(t, state, goal=None, task=None):
            last = c.turns(t)[-1]["id"]
            # Active can precede the message. Allow the existing ten-second
            # refresh to see it before comparing live and cold readers.
            line = dict(kind="task", text=task) if task else None
            expected = live.see(t, state, last, goal, line)
            if not cut.proc:
                cut.start()
            assert cut.see(t, state, last, goal, line) == expected
            assert live.peer == cut.peer == lab.server.pid
            return expected

        def maybe_cut():
            if rng.choice([True, False]):
                cut.stop()

        agree(a, "Finished")
        agree(b, "Finished")
        with terminal(lab, a) as term:
            gate = lab.hold()
            term.submit("hold")
            until(lab.plan.empty)
            maybe_cut()
            agree(a, "Running", task="hold")
            gate.set()
            agree(a, "Finished")
            lab.plan.put(dict(cmd="printf ok > receipt", sandbox_permissions="require_escalated",
                              justification="Create the disposable receipt?"))
            gate = lab.hold()
            term.submit("test question")
            term.see("Create the disposable receipt?")
            cut.stop()
            agree(a, "Permission", task="test question")
            cut.stop()
            term.enter()
            until(lab.plan.empty)
            agree(a, "Running", task="test question")
            gate.set()
            agree(a, "Finished")
            assert (lab.cwd / "receipt").read_text() == "ok"
            gate = lab.hold()
            term.submit("cancel")
            until(lab.plan.empty)
            agree(a, "Running", task="cancel")
            term.see("esc to interrupt")
            maybe_cut()
            os.write(term.fd, b"\x1b")
            assert not agree(a, "StoppedByYou")["resume"]
            gate.set()
            print(index, "terminal, permission, Escape")

            first = lab.hold()
            second = lab.hold()
            before = len(c.turns(a))
            c.call("thread/goal/set", threadId=a, status="active", objective="Keep working.", origin="user")
            until(lambda: lab.plan.qsize() == 1)
            assert agree(a, "Running", "Active")["line"] == dict(kind="goal", text="Keep working.")
            maybe_cut()
            first.set()
            until(lab.plan.empty)
            assert len(c.turns(a)) >= before + 2
            assert agree(a, "Running", "Active")["line"] == dict(kind="goal", text="Keep working.")
            term.submit("/goal pause")
            assert agree(a, "Running", "Paused")["line"] is None
            maybe_cut()
            second.set()
            assert agree(a, "Finished", "Paused")["line"] == dict(kind="reply", text="ACK")
            c.call("thread/goal/set", threadId=a, status="complete", origin="user")
            agree(a, "Finished", "Complete")
            c.call("thread/goal/clear", threadId=a)
            agree(a, "Finished")
            print(index, "goal across turns, pause, completion and clear")

            with terminal(lab, b) as other:
                one = lab.hold()
                term.submit("one")
                until(lab.plan.empty)
                agree(a, "Running", task="one")
                two = lab.hold()
                other.submit("two")
                until(lab.plan.empty)
                maybe_cut()
                agree(b, "Running", task="two")
                two.set()
                agree(b, "Finished")
                agree(a, "Running", task="one")
                one.set()
                agree(a, "Finished")
                print(index, "interleaved turns")

            cut.stop()
            for j in range(3):
                lab.plan.put(f"answer-{j}")
                term.submit(f"fast-{j}")
                term.see(f"answer-{j}")
                live.see(a, "Finished", c.turns(a)[-1]["id"])
            agree(a, "Finished")
            cut.stop()
            lab.plan.put("cold-answer")
            term.submit("cold")
            term.see("cold-answer")
            live.see(a, "Finished", c.turns(a)[-1]["id"])
        lab.stop()
        until(lambda: live.rows[a]["watch"].startswith("NotWatching"))
        c = lab.start()
        assert agree(a, "Finished")["line"] == dict(kind="reply", text="cold-answer")
        assert a not in c.call("thread/loaded/list")["data"]
        print(index, "missed turns, sleeping readback")

        with terminal(lab, b) as term:
            gate = lab.hold()
            term.submit("kill")
            until(lab.plan.empty)
            agree(b, "Running", task="kill")
            maybe_cut()
            lab.server.kill()
            lab.server.wait(5)
            gate.set()
            until(lambda: live.rows[b]["watch"].startswith("NotWatching"))
        lab.stop()
        c = lab.start()
        assert agree(b, "CutOff")["resume"]
        assert b not in c.call("thread/loaded/list")["data"]
        print(index, "killed daemon, interrupted turn")
        cut.stop()
        c.call("thread/resume", threadId=a, excludeTurns=True)  # Revert requires a loaded thread.
        old = c.turns(a)[-1]["id"]
        c.call("thread/revert",threadId=a,beforeTurnId=old)
        assert c.turns(a)[-1]["id"] != old
        until(lambda: live.rows[a]["id"] != old, 12)
        agree(a,"Finished")
        print(index,"revert matched cold observer")



def repeated_timeout():
    # Lose A's reply on every connection. B must still show its result.
    with tempfile.TemporaryDirectory(dir=".", prefix=".cx-") as tmp, private(Path(tmp).resolve()) as lab:
        (lab.root / ".codex").symlink_to(lab.home)
        directory = lab.home / "app-server-control"
        directory.mkdir()
        attempts = []

        def serve(ws):
            with suppress(ConnectionClosed):
                replies(ws)

        def replies(ws):
            for raw in ws:
                msg = json.loads(raw)
                if "id" not in msg:
                    continue
                t = msg["params"].get("threadId")
                if t == "a":
                    attempts.append(t)
                    continue
                result = {
                    "initialize": {"codexHome": str(lab.home)},
                    "thread/read": {"thread": {"id": t, "status": {"type": "idle"}}},
                    "thread/turns/list": {"data": [{"id": "019abc00-0000-7000-8000-000000000001",
                                                      "status": "completed", "completedAt": 2}]},
                    "thread/goal/get": {"goal": None},
                }[msg["method"]]
                ws.send(json.dumps({"id": msg["id"], "result": result}))

        with unix_serve(serve, str(directory / "app-server-control.sock")) as server:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            observer = Observer(lab, ["a", "b"])
            try:
                until(lambda: len(attempts) >= 3, 18)
                assert observer.rows["b"]["state"] == "Finished", observer.rows
                assert len(set(observer.losses["a"])) == 1, observer.losses
            finally:
                observer.stop()
        print("repeated timeout preserves first loss and other chat")


repeated_timeout()
with tempfile.TemporaryDirectory(dir=".", prefix=".cx-") as home:
    tmp = str(Path(home).resolve())
    (Path(tmp) / "cx").mkdir()
    assert "0.179.0" in subprocess.check_output([shutil.which("codex"), "--version"], text=True, env={"HOME":tmp,"CODEX_HOME":tmp+"/cx","PATH":"/usr/bin"})
for i in range(3):
    trial(i)
