"""Run with a rig-pages libtest executable. Only disposable Codex homes and a local model."""

import json
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import uuid
from contextlib import contextmanager, suppress
from pathlib import Path

from websockets.exceptions import ConnectionClosed
from websockets.sync.client import unix_connect
from websockets.sync.server import unix_serve

from lab import message, private, seeded, until

WORDS = "  Walk the cliffs.\n潮\n"


@contextmanager
def setup(proxy=False):
    with tempfile.TemporaryDirectory(prefix=".cx-", dir=Path.cwd()) as tmp, private(tmp) as lab:
        (lab.root / "act-test").touch()
        (lab.root / ".codex").symlink_to(lab.home)
        control = lab.home / "app-server-control"
        control.mkdir(exist_ok=True)
        lab.control = control / "app-server-control.sock"
        if not proxy:
            lab.control.symlink_to(lab.socket)
        lab.db = lab.root / "act.db"
        c = lab.start()
        t = seeded(lab, c)
        lab.params = dict(ACT_THREAD=t, ACT_TURN=c.turns(t)[-1]["id"], ACT_CHANGE="1", ACT_ID=str(uuid.uuid4()))
        yield lab, c, t


def invoke(lab, op, kill=None):
    env = dict(lab.env, **lab.params, ACT_OP=op, ACT_KILL=kill or "")
    cmd = [str(Path(sys.argv[1]).resolve()), "--ignored", "--nocapture", "messaging::act::tests::private_act"]
    with subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, text=True) as p:
        try:
            if kill:
                marker = lab.root / "stage"
                until(lambda: (marker.exists() and marker.read_text() == kill) or p.poll() is not None, 12)
                assert p.poll() is None and marker.read_text() == kill, kill
                p.kill()
            output = p.communicate(timeout=15)[0]
        finally:
            if p.poll() is None:
                p.kill()
                p.wait(timeout=3)
        assert p.returncode == (-signal.SIGKILL if kill else 0), (op, output)
        if not kill:
            assert "1 passed" in output, output
        return output


def row(lab, query, args=()):
    db = sqlite3.connect(f"file:{lab.db}?mode=ro", uri=True)
    try:
        return db.execute(query, args).fetchone()
    finally:
        db.close()


@contextmanager
def counted(lab, point=None):
    calls = []
    dropped = threading.Event()

    def relay(front):
        with suppress(ConnectionClosed), unix_connect(str(lab.socket), close_timeout=1) as back:
            for raw in front:
                msg = json.loads(raw)
                method = msg["method"]
                if method in ("thread/queue/add", "turn/start", "turn/steer"):
                    client = msg["params"]["clientUserMessageId"]
                    saved = row(lab, "select evidence,request from attempt where client=?", (client,))
                    calls.append((client, method))
                    assert saved and saved[0] == "pending", (client, saved)
                    assert json.loads(saved[1])["text"] == msg["params"]["input"][0]["text"] == WORDS
                if (point == "partial" and method == "thread/items/list"
                        and msg["params"]["cursor"] and not dropped.is_set()):
                    dropped.set()
                    front.close()
                    return
                back.send(raw)
                if "id" not in msg:
                    continue
                while True:
                    reply = back.recv(timeout=5)
                    if json.loads(reply).get("id") != msg["id"]:
                        continue
                    if point == "write" and method == "thread/queue/add":
                        (lab.root / "stage").write_text("write")
                        front.recv(timeout=5)
                        return
                    front.send(reply)
                    break

    with unix_serve(relay, str(lab.control), close_timeout=1) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        yield calls


def crash(point):
    with setup(proxy=True) as (lab, c, t), counted(lab, point) as calls:
        gate = lab.hold()
        try:
            busy = c.call("turn/start", threadId=t, **message("busy"))
            until(lab.plan.empty)
            lab.params.update(ACT_TURN=busy["turn"]["id"], ACT_RUNNING="1")
            invoke(lab, "later", point)
            if point == "before-claim":
                assert row(lab, "select text from draft") == (WORDS,)
                assert not row(lab, "select client from attempt")
            else:
                assert row(lab, "select text from draft") == ("",)
                text, state = row(lab, "select request,evidence from attempt")
                assert json.loads(text)["text"] == WORDS
                assert state == ("queued" if point == "saved" else "pending")
                invoke(lab, "later")
                invoke(lab, "observe")
                assert row(lab, "select text from draft") == ("",)
                assert row(lab, "select evidence from attempt")[0] == (
                    "unknown" if point == "after-claim" else "queued"
                )
            expected = int(point not in ("before-claim", "after-claim"))
            assert calls == [(lab.params["ACT_ID"], "thread/queue/add")] * expected, calls
            print(point, "calls", len(calls), "words intact", flush=True)
        finally:
            gate.set()


def now():
    with setup(proxy=True) as (lab, c, t), counted(lab) as calls:
        expected = []
        for pair in range(25):
            gate = lab.hold()
            try:
                lab.params.pop("ACT_RUNNING", None)
                start, steer = str(uuid.uuid4()), str(uuid.uuid4())
                lab.params.update(ACT_ID=start, ACT_CHANGE=str(pair * 2 + 1))
                invoke(lab, "now")
                invoke(lab, "now")
                until(lab.plan.empty)
                turn = c.turns(t)[-1]["id"]
                lab.params.update(ACT_ID=steer, ACT_TURN=turn, ACT_RUNNING="1", ACT_CHANGE=str(pair * 2 + 2))
                invoke(lab, "now")
                invoke(lab, "now")
            finally:
                gate.set()
            c.wait("turn/completed", t)
            for client in (start, steer):
                lab.params.update(ACT_ID=client)
                invoke(lab, "observe")
                assert row(lab, "select read_turn from attempt where client=?", (client,)) == (turn,)
            expected.extend([(start, "turn/start"), (steer, "turn/steer")])
            assert calls == expected, calls
        print("50 state changes, 50 calls, 50 reads despite replay", flush=True)
        # The old turn finished between claim and the steer. Only a new ID can retry.
        stale = str(uuid.uuid4())
        lab.params.update(ACT_ID=stale, ACT_CHANGE="51")
        invoke(lab, "now")
        invoke(lab, "now")
        assert calls == expected + [(stale, "turn/steer")]
        state, original = row(lab, "select evidence,request from attempt where client=?", (stale,))
        assert state == "refused" and json.loads(original)["text"] == WORDS
        print("stale steer refused, words kept, no automatic retry", flush=True)


def history():
    with setup(proxy=True) as (lab, c, t), counted(lab, "partial") as calls:
        old = lab.params["ACT_ID"]
        invoke(lab, "now")
        c.wait("turn/completed", t)
        for _ in range(51):
            c.call("turn/start", threadId=t, **message("filler"))
            c.wait("turn/completed", t)
        latest = c.call("thread/turns/list", threadId=t, itemsView="notLoaded", sortDirection="desc", limit=1)
        lab.params.update(ACT_TURN=latest["data"][0]["id"], ACT_ID=str(uuid.uuid4()), ACT_CHANGE="2", ACT_OLDER=old)
        invoke(lab, "now")
        c.wait("turn/completed", t)
        invoke(lab, "partial")
        assert row(lab, "select evidence from attempt where id=2") == ("read",)
        state, diagnostic = row(lab, "select evidence,diagnostic from attempt where id=1")
        assert state == "pending" and "disconnected" in diagnostic.lower(), (state, diagnostic)
        assert calls == [(old, "turn/start"), (lab.params["ACT_ID"], "turn/start")]
        lab.params["ACT_ID"] = old
        result = invoke(lab, "observe")
        assert len(calls) == 2
        assert "Read(" in result, result
        print("read proof beyond 100 items", flush=True)


def controls():
    with setup() as (lab, c, t):
        gate = lab.hold()
        invoke(lab, "now")
        until(lab.plan.empty)
        lab.params.update(ACT_TURN=c.turns(t)[-1]["id"], ACT_RUNNING="1")
        lab.params.update(ACT_ID=str(uuid.uuid4()), ACT_CHANGE="2")
        invoke(lab, "later")
        assert "Queued" in invoke(lab, "observe")
        lab.params["ACT_QUEUE"] = row(lab, "select queue from attempt where id=2")[0]
        assert 'Some("deleted")' in invoke(lab, "remove")
        assert not c.call("thread/queue/list", threadId=t)["data"]
        invoke(lab, "stop")
        gate.set()
        assert c.wait("turn/completed", t)["params"]["turn"]["status"] == "interrupted"
        print("queue, remove and stop", flush=True)


def approval(allow):
    with setup() as (lab, c, t):
        lab.plan.put(dict(cmd="echo ok >> receipt", sandbox_permissions="require_escalated",
                          justification="Write a disposable receipt?"))
        lab.plan.put("finished")
        turn = c.call("turn/start", threadId=t, **message("ask"))
        c.wait("item/commandExecution/requestApproval", t)
        lab.params.update(ACT_TURN=turn["turn"]["id"], ACT_RUNNING="1")
        invoke(lab, "allow" if allow else "deny")
        assert c.wait("turn/completed", t)["params"]["turn"]["status"] == "completed"
        f = lab.cwd / "receipt"
        assert (f.read_text() if f.exists() else "") == ("ok\n" if allow else "")
        print("allow" if allow else "deny", "executions", int(allow), flush=True)


if __name__ == "__main__":
    for phase in ("before-claim", "after-claim", "write", "receipt", "saved"):
        crash(phase)
    now()
    history()
    controls()
    approval(False)
    approval(True)
