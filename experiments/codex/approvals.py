"""Q1. Resolve the terminal's pending question with or without a gap in all clients."""

import time

from lab import private, seeded
from terminal import terminal

ASK = "item/commandExecution/requestApproval"
REASON = "Create the disposable receipt?"


def allow(c, request, t):
    assert request["params"]["reason"] == REASON
    c.send(id=request["id"], result={"decision": "accept"})
    assert c.wait("turn/completed", t)["params"]["turn"]["status"] == "completed"


def trial(gap):
    with private() as lab:
        creator = lab.start()
        t = seeded(lab, creator)
        creator.close()
        with terminal(lab, t) as term:
            lab.plan.put(
                dict(
                    cmd="printf ok > receipt", sandbox_permissions="require_escalated", justification=REASON
                )
            )
            lab.plan.put("confirmed")
            term.submit("test question")
            term.see(REASON)
            observer = lab.client()
            observer.call("thread/resume", threadId=t, excludeTurns=True)
            ask = observer.wait(ASK, t)
            if gap:
                observer.close()
            else:
                allow(observer, ask, t)
                term.see("confirmed")
                assert REASON not in term.text()
        if gap:
            time.sleep(1.5)
            fresh = lab.client()
            fresh.call("thread/resume", threadId=t, excludeTurns=True)
            again = fresh.wait(ASK, t)
            assert (again["id"], again["params"]["itemId"]) == (ask["id"], ask["params"]["itemId"])
            allow(fresh, again, t)
        assert (lab.cwd / "receipt").read_text() == "ok"
        print("confirmed after disconnect" if gap else "confirmed in terminal")


for gap in (False, True):
    trial(gap)
