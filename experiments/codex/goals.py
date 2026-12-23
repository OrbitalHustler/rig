"""Q3. Can a terminal pause be detected, including one after an automatic pause?"""

import time

from lab import private, seeded, until, users
from terminal import terminal


def pause_event(c):
    while True:
        p = c.wait("thread/goal/updated")["params"]
        if p["goal"]["status"] == "paused":
            return p


def pause_again(c, t, term, saved, later):
    c.events.clear()
    if later:
        time.sleep(3)
    before = int(time.time())
    term.submit("/goal pause")
    until(lambda: "› /goal pause" not in term.text())
    update = pause_event(c)
    after = c.call("thread/goal/get", threadId=t)["goal"]
    delta = before - saved["updatedAt"]
    if later:
        assert delta >= 3
    else:
        assert delta == 0 and int(time.time()) == before
    assert update["goal"] == after
    changed = sorted(k for k in after if saved[k] != after[k])
    print("terminal pause event", delta, "seconds later, changed", changed)


with private() as lab:
    c = lab.start()
    t = seeded(lab, c)
    with terminal(lab, t) as term:
        for trial in range(12):
            gate = lab.hold()
            c.call(
                "thread/goal/set",
                threadId=t,
                origin="user",
                status="active",
                objective="Return the acknowledgement.",
            )
            until(lab.plan.empty)
            c.events.clear()
            if trial % 2 == 0:
                term.submit("/goal pause")
            else:
                until(lambda: time.time() % 1 < 0.1)
                assert c.call("thread/goal/get", threadId=t)["goal"]["status"] == "active"
                reply = c.call("thread/goal/set", threadId=t, origin="automatic", status="paused")
            event = pause_event(c)
            assert event["turnId"] is None
            saved = c.call("thread/goal/get", threadId=t)["goal"]
            assert saved == event["goal"]
            if trial % 2:
                assert reply["goal"] == saved
                pause_again(c, t, term, saved, later=trial % 4 == 3)
            again = c.call("thread/goal/set", threadId=t, origin="automatic", status="paused")
            if trial == 0:
                print("event fields", sorted(event), "saved fields", sorted(saved))
            # Check whether the daemon itself distinguishes a previous user pause.
            resume = c.call("thread/goal/set", threadId=t, origin="automatic", status="active")
            c.call("thread/goal/set", threadId=t, origin="user", status="paused")
            print(
                "terminal" if not trial % 2 else "automatic",
                "actor",
                event.get("origin"),
                saved.get("origin"),
                "re-pause",
                again["goal"]["status"],
                "auto-resume",
                resume["goal"]["status"],
            )
            gate.set()
            assert c.wait("turn/completed", t)["params"]["turn"]["status"] == "completed"
            assert not users(c.turns(t)[-1])
            c.call("thread/goal/clear", threadId=t)
            c.events.clear()
