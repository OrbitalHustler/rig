"""Q3. Compare a TUI pause with an automatic pause during the same kind of turn."""

from lab import private, seeded, until, users
from terminal import terminal


def pause_event(c):
    while True:
        p = c.wait("thread/goal/updated")["params"]
        if p["goal"]["status"] == "paused":
            return p


with private() as lab:
    c = lab.start()
    t = seeded(lab, c)
    with terminal(lab, t) as term:
        for trial in range(6):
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
                c.call("thread/goal/set", threadId=t, origin="automatic", status="paused")
            event = pause_event(c)
            assert event["turnId"] is None
            saved = c.call("thread/goal/get", threadId=t)["goal"]
            assert saved == event["goal"]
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
