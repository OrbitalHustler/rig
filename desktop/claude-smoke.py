"""Run after desktop-build. Real CCAM, CLI and Electron with a disposable home and simulated model."""

import getpass
import http.server
import json
import shlex
import shutil
import sqlite3
import subprocess as sp
import tempfile
import threading
import time
import uuid
from pathlib import Path

sandbox = tempfile.TemporaryDirectory(prefix="rig-live-")
root = Path(sandbox.name)
observed = []

base = Path.cwd() / "target/debug"
cli = shutil.which("claude")
bin = root / ".local/bin"
bin.mkdir(parents=True)
(bin / "ccam").symlink_to(shutil.which("ccam"))
env = {
    "HOME": str(root),
    "PATH": str(bin) + ":/usr/bin:/bin",
    "TERM": "xterm",
    "USER": getpass.getuser(),
    "SHELL": "/bin/bash",
}


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        b = self.rfile.read(int(self.headers.get("Content-Length", 0)))

        def respond(s, t="application/json"):
            data = s.encode()
            self.send_response(200)
            self.send_header("Content-Type", t)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        if "/v1/messages" not in self.path:
            return respond("{}")
        req = json.loads(b)
        answer = (
            "THIRD" if b"WAKE-RIG" in b else "SECOND" if b"Rig wake" in b else "FIRST"
        )
        if b"STOP-TEST" in b and req.get("stream") and req.get("tools"):
            if b"Continue." in b:
                answer = "RESUMED"
            else:
                time.sleep(5)
        m = {
            "id": "msg_" + answer,
            "type": "message",
            "role": "assistant",
            "content": [],
            "model": req["model"],
            "stop_reason": None,
            "stop_sequence": None,
            "usage": {"input_tokens": 5, "output_tokens": 1},
        }
        if not req.get("stream"):
            return respond(
                json.dumps(
                    dict(
                        m,
                        content=[{"type": "text", "text": answer}],
                        stop_reason="end_turn",
                    )
                )
            )
        events = [
            {"type": "message_start", "message": m},
            {
                "type": "content_block_start",
                "index": 0,
                "content_block": {"type": "text", "text": ""},
            },
            {
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": answer},
            },
            {"type": "content_block_stop", "index": 0},
            {
                "type": "message_delta",
                "delta": {"stop_reason": "end_turn", "stop_sequence": None},
                "usage": {"output_tokens": 1},
            },
            {"type": "message_stop"},
        ]
        if b"WAKE-RIG" not in b and b"tool_result" not in b and req.get("tools"):
            events[1]["content_block"] = {
                "type": "tool_use",
                "name": "Bash",
                "id": "toolu_test",
                "input": {},
            }
            events[2]["delta"] = {
                "type": "input_json_delta",
                "partial_json": json.dumps(
                    {
                        "command": shlex.quote(str(base / "rig"))
                        + " conversation wait --in 2s --request-id "
                        + str(uuid.uuid4())
                    }
                ),
            }
            events[4]["delta"]["stop_reason"] = "tool_use"

        if req.get("tools"):
            observed.append((answer, req["model"], req.get("output_config", {}).get("effort")))
        respond(
            "".join(
                "event: " + e["type"] + "\ndata: " + json.dumps(e) + "\n\n"
                for e in events
            ),
            "text/event-stream",
        )


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=server.serve_forever, daemon=True).start()
(bin / "claude").write_text(
    f'#!/bin/sh\nexport ANTHROPIC_API_KEY=local-test ANTHROPIC_BASE_URL=http://127.0.0.1:{server.server_port} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1\nexec {shlex.quote(cli)} "$@"\n'
)
(bin / "claude").chmod(0o700)
cfg = root / "cfg"
cfg.mkdir()
(cfg / ".claude.json").write_text(
    json.dumps(
        {
            "hasCompletedOnboarding": True,
            "customApiKeyResponses": {"approved": ["local-test"]},
        }
    )
)


def run(*args, data=""):
    return sp.check_output(args, input=data, text=True, env=env, cwd=root, timeout=20)


print(run("ccam", "import", cfg, "--name", "beta", "-y"))
profile = root / "rig"
profile.mkdir(mode=0o700)
core = sp.Popen([base / "rig-core", "serve", "--profile", profile], env=env, cwd=root)
try:
    for _ in range(100):
        if (profile / "claude.sock").exists():
            break
        time.sleep(0.05)
    sp.run(["node", "desktop/claude-smoke.mjs", root], timeout=55, check=True)
    with sqlite3.connect(profile / "pages.sqlite") as db:
        for _ in range(50):
            receipts = db.execute(
                "SELECT count(DISTINCT read_turn) FROM attempt WHERE evidence='read'"
            ).fetchone()[0]
            if receipts == 5:
                break
            time.sleep(0.1)
        assert receipts == 5, receipts
        assert db.execute("SELECT count(*) FROM conversations").fetchone() == (1,)
    assert any(t == "FIRST" and e == "medium" for t, m, e in observed), observed
    assert any(t == "SECOND" and e == "high" for t, m, e in observed), observed
    assert any(t == "THIRD" and "opus" in m for t, m, e in observed), observed
    print("Claude approval, idle wake, model change and resume passed")
finally:
    for agent in json.loads(run("ccam", "run", "beta", "agents", "--json")):
        if Path(agent["cwd"]).is_relative_to(profile):
            run("ccam", "run", "beta", "stop", agent["id"])
    core.terminate()
    core.wait(timeout=4)
    server.shutdown()
    time.sleep(1)
    sandbox.cleanup()
