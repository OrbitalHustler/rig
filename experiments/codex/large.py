"""Private live-turn delivery proof. Pass the rig-pages libtest executable."""

import json
import sys
import threading
import time
import uuid

import lab
from act import invoke, row, setup


def proof(size):
    gate = threading.Event()

    def stream(server):
        server.rfile.read(int(server.headers["Content-Length"]))
        server.send_response(200)
        server.send_header("Content-Type", "text/event-stream")
        server.end_headers()

        def emit(**event):
            server.wfile.write(f"data: {json.dumps(event)}\n\n".encode())

        response = {"id": "resp_" + uuid.uuid4().hex}
        emit(type="response.created", response=response)
        for i in range(size - 1):
            out = dict(type="message", role="assistant", phase="commentary",
                       id="msg_" + uuid.uuid4().hex,
                       content=[dict(type="output_text", text=f"Step {i}")])
            emit(type="response.output_item.done", output_index=i, item=out)
        gate.wait(50)
        emit(type="response.completed", response=dict(response, status="completed", output=[]))

    with setup() as (home, client, thread):
        original = lab.Model.do_POST
        lab.Model.do_POST = stream
        try:
            turn = client.call("turn/start", threadId=thread, **lab.message("start"))["turn"]["id"]
            probe = home.client()

            def last():
                result = probe.call("thread/items/list", threadId=thread, turnId=turn,
                                    limit=1, sortDirection="desc")
                return result["data"] and result["data"][0]["item"].get("text") == f"Step {size-2}"

            lab.until(last, 45)
            home.params.update(ACT_TURN=turn, ACT_RUNNING="1")
            start = time.perf_counter()
            invoke(home, "now")
            gate.set()

            def received():
                invoke(home, "observe")
                return row(home, "select evidence,read_turn from attempt") == ("read", turn)

            lab.until(received, 2)
            elapsed = time.perf_counter() - start
            print(size, "items, confirmed in", round(elapsed * 1000), "ms", flush=True)
            assert elapsed < 2
        finally:
            gate.set()
            lab.Model.do_POST = original


if __name__ == "__main__":
    assert len(sys.argv) == 2
    for size in (8000, 11000):
        proof(size)
