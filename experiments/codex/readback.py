"""Q6. Time sequential catch-up of 50 real short histories with a loopback model."""

import statistics
import time

from lab import private, seeded, users


def sweep(c, known, loaded):
    start = time.perf_counter()
    opened = set(c.call("thread/loaded/list", limit=100)["data"])
    assert opened == (set(known) if loaded else set())
    for t, key in known.items():
        state = c.call("thread/read", threadId=t)["thread"]["status"]["type"]
        assert state == ("idle" if loaded else "notLoaded")
        assert c.call("thread/goal/get", threadId=t)["goal"] is None
        (turn,) = c.turns(t)
        assert turn["status"] == "completed" and users(turn)[0]["clientId"] == key
    return round((time.perf_counter() - start) * 1000, 1)


with private() as lab:
    c = lab.start()
    known = {}
    for _ in range(50):
        t = seeded(lab, c)
        known[t] = users(c.turns(t)[0])[0]["clientId"]
    assert len(known) == 50
    for loaded in (True, False):
        if not loaded:
            lab.stop()
            c = lab.start()
        times = [sweep(c, known, loaded) for _ in range(10)]
        print("loaded" if loaded else "unloaded", "ms", times, "median", statistics.median(times))
    assert not c.call("thread/loaded/list")["data"]
