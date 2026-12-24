"""Talk over the admitted window on a private Codex with a local scripted model."""

from concurrent.futures import ThreadPoolExecutor
import json
import random
import sys
import threading
import time
import uuid
from pathlib import Path

from lab import Model, message, private, seeded, until

sys.path.insert(0, str(Path("tests/wake").resolve()))
from list import Listing, KEY


class Streaming(Model):
    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.server.ready.set()
        self.server.send_first.wait(10)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def send(event, **fields):
            self.wfile.write(
                ("data: " + json.dumps(dict(type="response." + event, **fields)) + "\n\n").encode()
            )
            self.wfile.flush()

        answer = dict(
            type="message", role="assistant", id="msg_pier", phase="final_answer", content=[]
        )
        send("created", response=dict(id="resp_pier"))
        send("output_item.added", output_index=0, item=answer)
        for text in ["Harbour ", "open"]:
            send(
                "output_text.delta",
                output_index=0,
                item_id=answer["id"],
                content_index=0,
                delta=text,
            )
        self.server.finish.wait(10)
        answer["content"] = [dict(type="output_text", text="Harbour open")]
        send("output_item.done", output_index=0, item=answer)
        send("completed", response=dict(id="resp_pier", status="completed", output=[answer]))


def interrupt(c, t, turn, delay):
    time.sleep(delay)
    c.call("turn/interrupt", threadId=t, turnId=turn)
    # The previous trial may still be reporting its extra turn.
    while True:
        ended = c.wait("turn/completed", t)["params"]["turn"]
        if ended["id"] == turn:
            assert ended["status"] == "interrupted", ended
            return


def trial(f, pool):
    with private(f.root) as lab:
        (f.root / ".codex").symlink_to(lab.home)
        control = lab.home / "app-server-control"
        control.mkdir()
        (control / "app-server-control.sock").symlink_to(lab.socket)
        c = lab.start()
        t = seeded(lab, c)
        f.populate()
        with f.writer as db:
            db.execute(
                "UPDATE conversations SET cwd='work',root=?,session=? WHERE rig=?",
                (str(lab.home), t, KEY),
            )
        with f.window() as peer:
            serial = 0

            def request(kind, **fields):
                nonlocal serial
                serial += 1
                f.send_window(peer, serial, "talk", rig=KEY, talk=dict(kind=kind, **fields))
                while True:
                    r = f.window_reply(peer)
                    if r.get("id") == serial:
                        return r.get("value")

            def follow(turn):
                return request("follow", view=str(uuid.uuid4()), turn=turn)

            def latest():
                return c.call(
                    "thread/turns/list",
                    threadId=t,
                    itemsView="notLoaded",
                    sortDirection="desc",
                    limit=1,
                )["data"][0]

            page = request("page")
            assert page and page["turns"][0]["id"] == latest()["id"], page
            assert not follow(latest()["id"])
            lab.model.RequestHandlerClass = Streaming
            lab.model.ready = threading.Event()
            lab.model.send_first = threading.Event()
            lab.model.finish = threading.Event()
            c.call("turn/start", threadId=t, **message("Tide?"))
            assert lab.model.ready.wait(5)
            turn = latest()["id"]
            assert follow(turn)
            lab.model.send_first.set()
            text = ""
            while text != "Harbour open":
                event = f.window_reply(peer).get("talk", {})
                text += event.get("delta", "")
                assert "Harbour open".startswith(text)
            assert latest()["status"] == "inProgress"
            lab.model.finish.set()
            c.wait("turn/completed", t)
            assert request("page")["turns"][-1]["items"][-1]["parts"][0]["text"] == text
            print("Both deltas before completion match saved history")
            lab.model.RequestHandlerClass = Model
            gate = lab.hold()
            c.call(
                "thread/goal/set",
                threadId=t,
                origin="user",
                status="active",
                objective="Stay in port",
            )
            until(lab.plan.empty)
            turn = latest()["id"]
            interrupt(c, t, turn, 0)
            gate.set()
            until(lambda: c.call("thread/read", threadId=t)["thread"]["status"]["type"] == "idle")
            assert c.call("thread/goal/get", threadId=t)["goal"]["status"] == "active"
            assert not follow(turn)
            assert latest()["id"] == turn
            c.call("thread/goal/clear", threadId=t)
            print("Stopped turn with active goal stayed asleep")
            rng = random.Random(421)
            joined = extra = 0
            for i in range(200):
                gate = lab.hold()
                c.call(
                    "thread/goal/set",
                    threadId=t,
                    origin="user",
                    status="active",
                    objective="Check harbour %s" % i,
                )
                until(lab.plan.empty)
                turn = latest()["id"]
                delay = rng.random() * 0.025

                stop = pool.submit(interrupt, c, t, turn, delay)
                joined += bool(follow(turn))
                stop.result(timeout=10)
                gate.set()
                time.sleep(0.01)
                c.call("thread/goal/clear", threadId=t)
                if latest()["id"] != turn:
                    extra += 1
                    until(lambda: latest()["status"] != "inProgress")
                follow(None)
                c.events.clear()
                if i % 50 == 49:
                    print(i + 1, "trials", joined, "joins", extra, "extra turns")
            lab.stop()
            c = lab.start()
            assert c.call("thread/read", threadId=t)["thread"]["status"]["type"] == "notLoaded"
            assert not follow(turn)
            assert request("page")
            assert c.call("thread/read", threadId=t)["thread"]["status"]["type"] == "notLoaded"
            print("Idle and unloaded after restart stayed passive")


fixture = Listing()
try:
    fixture.setUp()
    with ThreadPoolExecutor(max_workers=1) as pool:
        trial(fixture, pool)
finally:
    fixture.doCleanups()
