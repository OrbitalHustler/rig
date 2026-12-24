"""Exercise the actual Window protocol, Core and a disposable Codex 0.179.0."""

import socket
import sys
import uuid
from pathlib import Path
from lab import private, seeded, until, message, users

sys.path.insert(0, str(Path("tests/wake").resolve()))
from list import Listing, KEY


def trial(f):
    with private(f.root) as lab:
        (f.root / ".codex").symlink_to(lab.home)
        control = lab.home / "app-server-control"
        control.mkdir(exist_ok=True)
        endpoint = control / "app-server-control.sock"
        endpoint.symlink_to(lab.socket)
        c = lab.start()
        t = seeded(lab, c)
        neighbors = [seeded(lab, c) for _ in range(90)]
        f.populate()
        with f.writer as db:
            db.executemany(
                "INSERT INTO conversations(rig,cwd,account,root,session,provider) VALUES(?,'work','',?,?,'codex')",
                [(str(uuid.uuid4()), str(lab.home), thread) for thread in neighbors],
            )
            db.executescript("""
                CREATE TABLE inspections(n INTEGER);
                CREATE TRIGGER inspect BEFORE INSERT ON approval BEGIN
                    INSERT INTO inspections VALUES(1);
                END;
            """)
            db.execute(
                "UPDATE conversations SET cwd='work',root=?,session=? WHERE rig=?",
                (str(lab.home), t, KEY),
            )

        def act(kind="read", **params):
            r = f.page("act", peer, rig=KEY, request=dict(kind=kind, **params))
            assert "value" in r, r
            return r["value"]

        def apply(kind, **params):
            r = act(kind, **params)
            assert r["outcome"] == "applied", r
            return r["snapshot"]

        def wait(check):
            def read():
                nonlocal last
                last = apply("read")
                if last["current"] and check(last):
                    return last

            last = None
            try:
                return until(read, 16)
            except TimeoutError:
                raise AssertionError(last) from None

        def work(kind):
            s = wait(lambda s: (s["work"] or {}).get("kind") == kind)
            return dict(change=s["change"], turn=s["work"]["turn"])

        with f.window() as peer:
            wait(lambda s: True)
            apply("edit", text="from disk")
        with f.window() as peer:
            assert wait(lambda s: True)["draft"] == "from disk"
            # Stall only a new provider connection, leaving the observer live.
            page = f.page("snapshot", peer)["value"]["tree"]["pages"][0]
            endpoint.unlink()
            with socket.socket(socket.AF_UNIX) as stall:
                stall.bind(str(endpoint))
                stall.listen()
                stall.settimeout(3)
                f.send_window(
                    peer,
                    2,
                    "act",
                    rig=KEY,
                    request=dict(kind="send", text="blocked", mode="Now", client=str(uuid.uuid4())),
                )
                blocked, _ = stall.accept()
                with blocked:
                    assert blocked.recv(4096).startswith(b"GET ")
                    assert apply("edit", text="saved during stall")["draft"] == "saved during stall"
                    assert (
                        f.page("save", peer, page=dict(page, body="kept"))["value"]["status"]
                        == "saved"
                    )
                endpoint.unlink()
                endpoint.symlink_to(lab.socket)
                while True:
                    reply = f.window_reply(peer)
                    if reply.get("id") == 2:
                        assert reply["value"]["outcome"] == "rejected", reply
                        break
            assert apply("read")["draft"] == "saved during stall"
            gate = lab.hold()
            params = dict(client=str(uuid.uuid4()), text="sail", mode="Now")
            try:
                assert apply("send", **params)["draft"] == ""
                shown = work("running")
                apply("edit", text="new")
                assert apply("send", **params)["draft"] == "new"
                assert act("send", **dict(params, text="changed"))["outcome"] == "rejected"
                assert apply("read", client=params["client"])["draft"] == "new"
                later = apply("send", client=str(uuid.uuid4()), text="later", mode="Later")
                queued = next(a for a in later["attempts"] if a["text"] == "later")
                assert queued["state"] == "queued", queued
                apply("remove", attempt=queued["id"], queue=queued["queue"])
                assert not c.call("thread/queue/list", threadId=t)["data"]
                missing = str(uuid.uuid4())
                queued = apply("send", client=missing, text="lost queue", mode="Later")["attempts"][
                    -1
                ]
                assert c.call(
                    "thread/queue/delete", threadId=t, queuedSubmissionId=queued["queue"]
                )["deleted"]
                assert act("stop", **dict(shown, change="0"))["outcome"] == "rejected"
                apply("stop", **shown)
            finally:
                gate.set()
            stopped = work("stopped")
            c.wait("turn/completed", t)
            apply("resume", client=str(uuid.uuid4()), **stopped)
            c.wait("turn/completed", t)
            check = wait(
                lambda s: (
                    not s["work"]
                    and any(
                        a["client"] == missing and a["state"] == "unknown" for a in s["attempts"]
                    )
                )
            )
            attempt = next(a for a in check["attempts"] if a["client"] == missing)
            assert attempt["client"] == missing and attempt["retryable"], attempt
            assert f.page("dashboard", peer)["value"]["issues"][0]["attempt"] == attempt["id"]
            # The user explicitly retries after seeing the uncertainty warning.
            retry = str(uuid.uuid4())
            apply("retry", client=retry, attempt=attempt["id"], change=check["change"])
            c.wait("turn/completed", t)
            assert sum(u.get("clientId") == retry for turn in c.turns(t) for u in users(turn)) == 1
            # Supply late evidence for that exact ID. It must retire the issue.
            c.call("turn/start", threadId=t, **message("lost queue", missing))
            c.wait("turn/completed", t)
            wait(lambda s: not s["work"] and all(a["state"] == "delivered" for a in s["attempts"]))
            assert not f.page("dashboard", peer)["value"].get("issues")
            assert (
                act(
                    "retry", client=str(uuid.uuid4()), attempt=attempt["id"], change=check["change"]
                )["outcome"]
                == "rejected"
            )
            assert (
                sum(
                    u.get("clientId") == params["client"]
                    for turn in c.turns(t)
                    for u in users(turn)
                )
                == 1
            )
            print(
                "Draft, replay, queue, Remove, Stop, Resume and automatic evidence passed",
                flush=True,
            )
            for choice in ("decline", "accept"):
                lab.plan.put(
                    dict(
                        cmd="echo ok >> receipt",
                        sandbox_permissions="require_escalated",
                        justification="Write a disposable receipt?",
                    )
                )
                lab.plan.put("finished")
                c.call("turn/start", threadId=t, **message("ask"))
                c.wait("item/commandExecution/requestApproval", t)

                def inspect():
                    shown = wait(lambda s: s["permission"])
                    reply = act("inspect", change=shown["change"])["snapshot"]
                    if shown["change"] != reply["change"] or not reply["permission"]:
                        return None  # See invalidated this read during the join.
                    if not reply["current"] and not reply["requests"]:
                        return None  # Stale before opening, so no join was made.
                    return reply

                def joins():
                    return db.execute("SELECT count(*) FROM inspections").fetchone()[0]

                shown = until(inspect, 16)
                prompt = shown["requests"][0]
                first = joins()
                assert first > 0
                for neighbor in neighbors:
                    c.call("turn/start", threadId=neighbor, **message("next"))
                    c.wait("turn/completed", neighbor)
                    assert apply("read")["change"] == shown["change"]
                assert joins() == first
                print("No extra lookups across 90 unrelated refreshes", flush=True)
                assert prompt["kind"] == "command" and "receipt" in prompt["command"], prompt
                assert act("answer", key="stale", decision="accept")["outcome"] == "rejected"
                # A stale decision can invalidate the watch while the join is in flight.
                assert wait(lambda s: s["permission"])["change"] == shown["change"]
                apply("answer", key=prompt["key"], decision=choice)
                c.wait("turn/completed", t)
                receipt = lab.cwd / "receipt"
                assert (receipt.read_text() if receipt.exists() else "") == (
                    "ok\n" if choice == "accept" else ""
                )
                assert act("answer", key=prompt["key"], decision=choice)["outcome"] == "rejected"
                print(choice, "passed", flush=True)


fixture = Listing()
try:
    fixture.setUp()
    trial(fixture)
finally:
    fixture.doCleanups()
