"""Private 0.179.0 reader proof. Only synthetic data, with a separate replay lab."""

import json
import shutil
import subprocess
import sys
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path

repo = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(repo / "experiments/codex"))

from lab import Model, message, private, seeded, until
from terminal import terminal


@contextmanager
def isolated():
    Path(".rig").mkdir(exist_ok=True)
    with (
        tempfile.TemporaryDirectory(dir=".rig", prefix=".cx-") as tmp,
        private(Path(tmp).resolve()) as lab,
    ):
        (lab.root / ".codex").symlink_to(lab.home)
        folder = lab.home / "app-server-control"
        folder.mkdir()
        (folder / "app-server-control.sock").symlink_to(lab.socket)
        yield lab


def prove(lab, c, t, select):
    raw = c.turns(t)
    ids = [(turn["id"], i) for turn in raw for i in turn["items"]]
    chosen = [(turn, i["id"]) for turn, i in ids if select(i)]
    proc = subprocess.run(
        [
            str(Path(sys.argv[1]).resolve()),
            "--ignored",
            "--nocapture",
            "history::tests::private_history",
        ],
        cwd=lab.cwd,
        env=dict(
            lab.env,
            RIG_TEST_HOME=str(lab.home),
            RIG_TEST_THREAD=t,
            RIG_TEST_DETAILS=json.dumps(chosen),
        ),
        text=True,
        stdout=subprocess.PIPE,
        check=True,
        timeout=90,
    )
    pages = [
        json.loads(x[5:]) for x in proc.stdout.splitlines() if x.startswith("PAGE ")
    ]
    assert all(len(p) <= 12 for p in pages)
    turns = []
    for page in reversed(pages):
        assert sum(bool(i["id"]) for turn in page for i in turn["items"]) <= 48
        for turn in page:
            if turns and turns[-1]["id"] == turn["id"]:
                turns[-1]["items"].extend(turn["items"])
            else:
                turns.append(turn)
    assert [r["id"] for r in raw] == [r["id"] for r in turns]
    actual = [(r["id"], i) for r in turns for i in r["items"] if i["id"]]
    assert len(ids) == len(actual), (len(ids), len(actual))
    for (turn, i), (seen, item) in zip(ids, actual):
        assert (turn, i["id"]) == (seen, item["id"]), (i["type"], i["id"], item["id"])
        if i["type"] == "commandExecution":
            command = i["command"]
            label = command if len(command) <= 200 else command[:200] + "…"
            assert (item["label"], item["state"]) == (label, i["status"])
        if i["type"] == "agentMessage":
            assert item["parts"][0]["text"] == i["text"]
        if i["type"] == "userMessage":
            assert item["parts"][0]["text"] == i["content"][0]["text"]
    parts = [
        json.loads(x[7:]) for x in proc.stdout.splitlines() if x.startswith("DETAIL ")
    ]
    assert len(parts) == len(chosen)
    for key, output in zip(chosen, parts):
        recorded = next(i for turn, i in ids if key == (turn, i["id"]))
        if recorded["type"] == "commandExecution":
            if len(recorded["command"]) > 200:
                assert output[0] == {"kind": "text", "text": recorded["command"]}
                output = output[1:]
            assert output == [
                {"kind": "text", "text": recorded["aggregatedOutput"] or "No output"}
            ]
    assert not any(i.get("text", "").startswith("Unsupported item") for _, i in actual)
    print(
        "pages",
        list(map(len, pages)),
        "items",
        len(actual),
        "details",
        len(parts),
        sorted({i["type"] for _, i in ids}),
    )
    return turns, dict(zip(chosen, parts))


class Script(Model):
    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        outs = self.server.plan.get(timeout=10)
        response = {"id": "resp_" + uuid.uuid4().hex}
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def send(t, **params):
            self.wfile.write(
                (
                    "data: " + json.dumps(dict(type="response." + t, **params)) + "\n\n"
                ).encode()
            )

        send("created", response=response)
        for i, item in enumerate(outs):
            send("output_item.done", output_index=i, item=item)
        send("completed", response=dict(response, status="completed", output=outs))


def call(name, **args):
    k = uuid.uuid4().hex
    return {
        "type": "function_call",
        "name": name,
        "id": "fc_" + k,
        "call_id": "call_" + k,
        "arguments": json.dumps(args),
    }


def final(text):
    return [
        {
            "type": "message",
            "role": "assistant",
            "phase": "final_answer",
            "id": "msg_" + uuid.uuid4().hex,
            "content": [{"type": "output_text", "text": text}],
        }
    ]


def live():
    with isolated() as l:
        c = l.start()
        t = seeded(l, c)
        with terminal(l, t) as term:
            l.model.RequestHandlerClass = Script
            l.plan.put([call("exec_command", cmd="printf 'North pier: %s metres' 14")])
            term.submit("Measure the north pier.")
            # The terminal folds completed work when the reply arrives.
            term.see("Ran printf")
            screen = term.text()
            assert "Measure the north pier." in screen
            l.plan.put(final("The north pier is 14 metres long."))
            term.see("The north pier is 14 metres long.")
            l.model.RequestHandlerClass = Model
            turns, details = prove(l, c, t, lambda i: i["type"] == "commandExecution")
            assert list(details.values()) == [
                [{"kind": "text", "text": "North pier: 14 metres"}]
            ]
            assert "North pier: %s metres" in screen
            if "--update" in sys.argv:
                fixture = {
                    "turns": turns,
                    "details": [
                        {"turn": a, "item": b, "parts": v}
                        for (a, b), v in details.items()
                    ],
                }
                (repo / "desktop/conversation/private.json").write_text(
                    json.dumps(fixture, indent="\t") + "\n"
                )
        c.call("thread/compact/start", threadId=t)
        until(
            lambda: any(
                i["type"] == "contextCompaction"
                for turn in c.turns(t)
                for i in turn["items"]
            )
        )
        l.model.RequestHandlerClass = Script
        shutil.copy(repo / "desktop/rig.png", l.cwd / "pixel.png")
        l.plan.put(
            [
                {
                    "type": "reasoning",
                    "summary": [{"type": "summary_text", "text": "A thought"}],
                    "id": "rs_1",
                },
                {
                    "type": "web_search_call",
                    "id": "ws_1",
                    "status": "completed",
                    "action": {"type": "search", "query": "flowers"},
                },
                {
                    "type": "custom_tool_call",
                    "name": "apply_patch",
                    "id": "ct_a",
                    "call_id": "call_a",
                    "input": "*** Begin Patch\n*** Add File: flower\n+daisy\n*** End Patch",
                },
                dict(call("sleep", duration_ms=10), namespace="clock"),
                call("view_image", path=str(l.cwd / "pixel.png")),
                call("exec_command", cmd="printf unavailable; exit 2"),
            ]
        )
        l.plan.put(final("Checked the sample"))
        c.call("turn/start", threadId=t, **message("Look at this sample"))
        until(
            lambda: any(
                i.get("text") == "Checked the sample" for i in c.turns(t)[-1]["items"]
            )
        )
        l.model.RequestHandlerClass = Model
        for i in range(10):
            l.plan.put("turn " + str(i))
            c.call("turn/start", threadId=t, **message("check " + str(i)))
            until(
                lambda i=i: any(
                    x.get("text") == "turn " + str(i) for x in c.turns(t)[-1]["items"]
                )
            )
        gate = l.hold()
        c.call("turn/start", threadId=t, **message("Do not lose me"))
        until(l.plan.empty)
        l.server.kill()
        l.server.wait()
        gate.set()
        l.stop()
        c = l.start()
        turns, details = prove(
            l,
            c,
            t,
            lambda i: (
                i["type"] not in {"userMessage", "agentMessage", "contextCompaction"}
            ),
        )
        assert turns[-1]["items"][-1]["text"] == "Cut off"
        assert any(
            i.get("text") == "Context compacted"
            for turn in turns
            for i in turn["items"]
        )
        assert [{"kind": "text", "text": "unavailable"}] in details.values()
        assert {i["type"] for turn in c.turns(t) for i in turn["items"]} == {
            "userMessage",
            "agentMessage",
            "commandExecution",
            "contextCompaction",
            "fileChange",
            "imageView",
            "reasoning",
            "sleep",
            "webSearch",
        }
        assert t not in c.call("thread/loaded/list")["data"]


def heavy():
    with isolated() as l:
        c = l.start()
        t = seeded(l, c)
        l.model.RequestHandlerClass = Script
        for start in range(0, 500, 10):
            l.plan.put(
                [
                    call("exec_command", cmd=f"printf 'station %03d' {i}")
                    for i in range(start, start + 10)
                ]
            )
        l.plan.put(final("500 stations checked"))
        c.call("turn/start", threadId=t, **message("Count stations"))
        assert c.wait("turn/completed", t)["params"]["turn"]["status"] == "completed"
        commands = [
            x for x in c.turns(t)[-1]["items"] if x["type"] == "commandExecution"
        ]
        assert len(commands) == 500, len(commands)
        checks = {
            x["id"]: x["aggregatedOutput"]
            for x in commands
            if x["aggregatedOutput"]
            in ("station 000", "station 063", "station 064", "station 499")
        }
        assert len(checks) == 4
        turns, details = prove(l, c, t, lambda i: i["id"] in checks)
        assert "station 499" not in str(turns)
        for (_, i), parts in details.items():
            assert parts[-1]["text"] == checks[i]
        with terminal(l, t) as term:
            term.see("500 stations checked")


# Rare event records, not live tool invocations. Import a synthetic rollout
# into a second empty home so Codex itself rebuilds and serves its history.
def replay():
    with isolated() as source, isolated() as l:
        t = seeded(source, source.start())
        source.stop()
        items = [
            {"type": "HookPrompt", "fragments": [{"text": "start", "hookRunId": "a"}]},
            {
                "type": "EnteredReviewMode",
                "user_facing_hint": "Review",
                "target": {"type": "uncommittedChanges"},
            },
            {
                "type": "SubAgentActivity",
                "kind": "started",
                "agent_thread_id": t,
                "agent_path": "/root",
            },
            {"type": "Plan", "text": "Measure"},
            {
                "type": "ImageGeneration",
                "status": "completed",
                "result": "",
                "revised_prompt": None,
            },
            {"type": "ExitedReviewMode", "review": "Done"},
            {"type": "FunctionCallOutput", "name": "example", "output": "daffodil"},
            {
                "type": "DynamicToolCall",
                "tool": "count",
                "arguments": {},
                "success": True,
                "status": "completed",
                "content_items": [],
            },
            {
                "type": "McpToolCall",
                "server": "local",
                "tool": "count",
                "arguments": {},
                "result": {"content": []},
                "status": "completed",
            },
            {
                "type": "CollabAgentToolCall",
                "tool": "wait",
                "status": "completed",
                "sender_thread_id": t,
                "receiver_thread_ids": [t],
                "agents_states": {},
            },
        ]
        p = next(source.home.rglob("rollout-*.jsonl"))
        out = []
        for x in map(json.loads, p.read_text().splitlines()):
            if (
                x["payload"].get("type") == "item_completed"
                and x["payload"]["item"]["type"] == "AgentMessage"
            ):
                for i, it in enumerate(items):
                    out.append(
                        dict(
                            x,
                            payload=dict(
                                x["payload"], item=dict(it, id="test" + str(i))
                            ),
                        )
                    )
            out.append(x)
        dest = l.home / p.relative_to(source.home)
        dest.parent.mkdir(parents=True)
        dest.write_text(
            "".join(json.dumps(dict(x, ordinal=i)) + "\n" for i, x in enumerate(out))
        )
        c = l.start()
        c.call("thread/resume", threadId=t)
        turns, details = prove(
            l,
            c,
            t,
            lambda i: (
                i["type"]
                not in {
                    "userMessage",
                    "agentMessage",
                    "enteredReviewMode",
                    "exitedReviewMode",
                }
            ),
        )
        assert len(turns[0]["items"]) == len(items) + 2
        with terminal(l, t) as term:
            for word in ("Review", "Started", "Measure", "Code review finished"):
                term.see(word)
        assert "Measure" in str(details)
        assert "Unsupported item" not in str(turns)


if __name__ == "__main__":
    live()
    replay()
    heavy()
