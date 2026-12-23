"""Q2. Lose a receipt before or after acceptance. Only the offline experiment repeats IDs."""

import time
import uuid
from collections import Counter

from lab import message, private, seeded, until, users


def trial(lab, c, t, method, active, mode):
    key = str(uuid.uuid4())
    params = dict(threadId=t, **message("test", key))
    gate = lab.hold()
    if active:
        busy = c.call("turn/start", threadId=t, effort="low", **message("busy"))
        until(lab.plan.empty)
        if method == "turn/steer":
            params["expectedTurnId"] = busy["turn"]["id"]

    def counts():
        pending = c.call("thread/queue/list", threadId=t)["data"]
        history = c.turns(t)
        matches = [z for z in history for u in users(z) if u["clientId"] == key]
        return (
            sum(q["clientUserMessageId"] == key for q in pending),
            len(matches),
            sum(z["status"] == "completed" for z in matches),
        )

    sender = lab.client()
    sender.send(method=method, id=42, params=params)
    if mode == "replay":  # Discard a known positive receipt at the adapter boundary.
        while True:
            item = sender.receive()
            if "method" not in item:
                assert item["id"] == 42 and "result" in item
                break
    elif mode == "unread":
        time.sleep(0.002)  # Give the server a head start without consuming the response.
    sender.close()
    first = counts()
    time.sleep(0.1)
    held = counts()
    if mode == "replay":
        c.call(method, **params)
    gate.set()
    if mode == "replay":
        until(lambda: counts()[2] == 2)
        if method != "turn/steer":
            c.call(method, **params)
            until(lambda: counts()[2] == 3)
    else:
        time.sleep(0.25)
        if not lab.plan.empty():  # No model call when disconnect beat acceptance.
            assert lab.plan.get_nowait() is gate
    return first, held, counts()


with private() as lab:
    c = lab.start()
    print("At close, after 100ms held, after release. Each triple counts queue, history, completed.")
    # Also test turn/start racing an already active turn.
    for method, active in (
        ("turn/start", False),
        ("turn/start", True),
        ("thread/queue/add", True),
        ("turn/steer", True),
    ):
        t = seeded(lab, c)
        for mode in ("replay", "immediate", "unread"):
            results = Counter(trial(lab, c, t, method, active, mode) for _ in range(5))
            print(method, "busy" if active else "idle", mode, results)
