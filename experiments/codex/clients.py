"""Q1. Join, steer and race a real terminal. Check saved inputs, not just RPC success."""

import os
import time
import uuid
from collections import Counter

from lab import message, private, seeded, until, users
from terminal import terminal


def follow(c, t):
    return c.call("thread/resume", threadId=t, excludeTurns=True)


def join(lab, t, term):
    observer = lab.client()
    gate = lab.hold()
    term.submit("hold turn")
    until(lab.plan.empty)
    status = observer.wait("thread/status/changed", t)
    print("before joining", status["params"]["status"]["type"])
    state = follow(observer, t)
    assert state["thread"]["status"]["type"] == "active"
    assert state["approvalPolicy"] == "on-request"
    turn = observer.turns(t)[-1]
    key = str(uuid.uuid4())
    observer.call("turn/steer", threadId=t, expectedTurnId=turn["id"], **message("addition", key))
    gate.set()
    observer.wait("turn/completed", t)
    saved = observer.turns(t)[-1]
    assert saved["status"] == "completed" and len(users(saved)) == 2
    assert key in [u["clientId"] for u in users(saved)]
    lab.plan.put("observer-reply")
    observer.call("turn/start", threadId=t, effort="low", **message("observer", str(uuid.uuid4())))
    term.see("observer-reply")
    observer.wait("turn/completed", t)
    return observer


def race(lab, t, c, term):
    counts = Counter()
    for i in range(12):
        before = len(c.turns(t))
        text, key = f"pane-{i}", str(uuid.uuid4())
        gate = lab.hold()
        term.type(text)
        if i % 3 != 2:
            term.enter()
            if i % 3 == 1:
                until(lab.plan.empty)
        receipt = c.call("turn/start", threadId=t, effort="low", **message(f"other-{i}", key))
        if i % 3 == 2:
            term.enter()
        until(lab.plan.empty)
        time.sleep(0.12)  # Widen the overlap, then use history to establish the actual order.
        gate.set()
        c.wait("turn/completed", t)
        turns = until(lambda: visible(c.turns(t)[before:], text, key))
        inputs = [u for turn in turns for u in users(turn)]
        order = "API first" if inputs[0]["clientId"] == key else "TUI first"
        counts[order, len(turns), bool(inputs[0]["clientId"] and inputs[1]["clientId"])] += 1
        assert receipt["turn"]["id"] in [z["id"] for z in turns]
        c.events.clear()
    print("First, turns, both have IDs", counts)


def visible(turns, text, key):
    items = [u for turn in turns for u in users(turn)]
    if len(items) < 2 or turns[-1]["status"] == "inProgress":
        return None
    assert len(items) == 2 and sum(u["clientId"] == key for u in items) == 1
    assert any(u["content"][0]["text"] == text and u["clientId"] != key for u in items)
    return turns


with private() as lab:
    c = lab.start()
    t = seeded(lab, c)
    c.close()
    with terminal(lab, t) as term:
        c = join(lab, t, term)
        race(lab, t, c, term)
        gate = lab.hold()
        term.submit("cancel")
        until(lab.plan.empty)
        term.see("esc to interrupt")
        os.write(term.fd, b"\x1b")
        c.wait("turn/completed", t)
        gate.set()
        last = c.turns(t)[-1]

        c.events.clear()
        term.submit("/new")
        fresh = c.wait("thread/started")["params"]["thread"]["id"]
        assert fresh != t
        term.submit("fresh")
        term.see("ACK")
        first = c.turns(fresh)[0]
        assert first["status"] == "completed" and users(first)[0]["clientId"]
        print("Heard /new without joining, then", sorted({e["method"] for e in c.events}))

    lab.stop()
    saved = lab.start().turns(t)[-1]
    assert all(saved[k] == last[k] for k in ("id", "status", "completedAt"))
    print("Escape after restart", saved["status"], "end time", saved["completedAt"] is not None)
