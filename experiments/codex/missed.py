"""Q4. Finish terminal turns with no observer, then read them warm and cold."""

from lab import private, seeded, users
from terminal import terminal


def catch_up(c, thread, checkpoint):
    state = c.call("thread/read", threadId=thread)["thread"]["status"]["type"]
    turns = c.turns(thread)
    assert turns[0]["id"] == checkpoint
    for i, turn in enumerate(turns[1:]):
        assert turn["status"] == "completed"
        (user,) = users(turn)
        assert user["content"][0]["text"] == f"question-{i}"
        assert turn["items"][-1]["text"] == f"answer-{i}"
    print(
        state,
        len(turns) - 1,
        "missed turns, completion events",
        sum(e["method"] == "turn/completed" for e in c.events),
    )
    return [(x["id"], users(x)[0]["clientId"]) for x in turns[1:]]


with private() as lab:
    c = lab.start()
    t = seeded(lab, c)
    checkpoint = c.turns(t)[0]["id"]
    c.close()
    with terminal(lab, t) as term:
        for i in range(4):
            lab.plan.put(f"answer-{i}")
            term.submit(f"question-{i}")
            term.see(f"answer-{i}")
        warm = catch_up(lab.client(), t, checkpoint)
        assert len(warm) == 4
    lab.stop()
    reader = lab.start()
    assert catch_up(reader, t, checkpoint) == warm
    assert t not in reader.call("thread/loaded/list")["data"]
    print("No resume, all client IDs present", all(key for _, key in warm))
