"""Warm Core, private Codex and the shipped desktop. Run after desktop-build."""

import json
import subprocess
import sys
import uuid
import tempfile
from pathlib import Path

from lab import private, message, seeded

sys.path.insert(0, str(Path("rules").resolve()))
from history import Script, call, final


def prepare(lab, dest):
    c = lab.start()
    t = seeded(lab, c)
    first = c.turns(t)[0]["id"]
    lab.model.RequestHandlerClass = Script
    for start in range(0, 500, 10):
        lab.plan.put(
            [
                call("exec_command", cmd=f"printf 'station %03d' {i}")
                for i in range(start, start + 10)
            ]
        )
    lab.plan.put(final("500 stations checked"))
    c.call("turn/start", threadId=t, **message("Count stations"))
    c.wait("turn/completed", t)
    lab.stop()
    path = next(lab.home.rglob("rollout-*.jsonl"))
    lines = path.read_text().splitlines()
    starts = [
        i for i, x in enumerate(lines) if json.loads(x)["payload"].get("type") == "task_started"
    ]
    a, b = starts
    # Repeat only this lab's seed. Keep the actual commands in the newest turn.
    output = dest.home / path.relative_to(lab.home)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w") as f:
        ordinal = 0

        def emit(line):
            nonlocal ordinal
            print(
                json.dumps(
                    dict(json.loads(line.replace(str(lab.cwd), str(dest.cwd))), ordinal=ordinal)
                ),
                file=f,
            )
            ordinal += 1

        for x in lines[:a]:
            emit(x)
        for i in range(1999):
            key = str(uuid.uuid7())
            answer = (
                (
                    "## Survey\n\n| Station | Tide |\n|---|---|\n| Pier | High |\n\n"
                    + "```txt\n"
                    + ("sample\n" * 40)
                    + "```"
                )
                if i % 7 == 0
                else "Done"
            )
            for x in lines[a:b]:
                if i and (
                    len(x) > 4000
                    or json.loads(x)["payload"].get("type") == "additional_tools"
                    or json.loads(x)["type"] == "turn_context"
                ):
                    continue
                emit(x.replace(first, key).replace('"ACK"', json.dumps(answer)))
        for x in lines[b:]:
            emit(x)
    c = dest.start()
    c.call("thread/resume", threadId=t, excludeTurns=True)
    meta = c.call("thread/read", threadId=t)["thread"]
    print(meta["cwd"] == str(dest.cwd), meta["path"] == str(output), output.stat().st_size)
    total = 0
    cursor = None
    while True:
        page = c.call(
            "thread/turns/list",
            threadId=t,
            itemsView="notLoaded",
            sortDirection="desc",
            limit=100,
            cursor=cursor,
        )
        total += len(page["data"])
        cursor = page["nextCursor"]
        if not cursor:
            break
    assert total == 2000, total
    return t


with (
    private() as source,
    tempfile.TemporaryDirectory(prefix="rig-talk-", dir="/tmp") as root,
    private(root) as lab,
):
    (lab.root / ".codex").symlink_to(lab.home)
    control = lab.home / "app-server-control"
    control.mkdir()
    (control / "app-server-control.sock").symlink_to(lab.socket)
    t = prepare(source, lab)
    subprocess.run(
        ["node", "experiments/codex/talk_window.mjs", lab.root, t], check=True, timeout=90
    )
