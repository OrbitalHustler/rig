"""Private Codex for questions 1-7. Only the model's HTTP replies are scripted."""

import json
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager, nullcontext
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Empty, SimpleQueue

from websockets.sync.client import unix_connect


def until(read, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if result := read():
            return result
        time.sleep(0.01)
    raise TimeoutError(read)


def message(text, key=None):
    data = {"input": [{"type": "text", "text": text}]}
    if key:
        data["clientUserMessageId"] = key
    return data


def users(turn):
    return [i for i in turn["items"] if i["type"] == "userMessage"]


class Client:
    def __init__(self, lab):
        self.ws = unix_connect(str(lab.socket), close_timeout=1, open_timeout=3)
        self.events = []
        self.seq = 0
        info = self.call(
            "initialize",
            clientInfo={"name": "probe", "version": "1"},
            capabilities={"experimentalApi": True},
        )
        assert info["codexHome"] == lab.env["CODEX_HOME"]
        self.send(method="initialized")

    def send(self, **data):
        self.ws.send(json.dumps(data))

    def receive(self):
        data = json.loads(self.ws.recv(timeout=5))
        if "method" in data:
            self.events.append(data)
        return data

    def call(self, method, **params):
        self.seq += 1
        self.send(id=self.seq, method=method, params=params)
        while True:
            data = self.receive()
            if "method" not in data:
                assert data["id"] == self.seq
                if "error" in data:
                    raise RuntimeError(method, data["error"])
                return data["result"]

    def wait(self, method, thread=None):
        while True:
            for i, item in enumerate(self.events):
                if item["method"] == method and (not thread or item["params"].get("threadId") == thread):
                    return self.events.pop(i)
            self.receive()

    def start(self, **extra):
        return self.call("thread/start", **extra)["thread"]["id"]

    def turns(self, thread):
        page = self.call(
            "thread/turns/list", threadId=thread, itemsView="full", sortDirection="asc", limit=50
        )
        assert not page["nextCursor"]
        return page["data"]

    def close(self):
        self.ws.close()


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/v1/responses":
            return self.send_error(404)
        self.rfile.read(int(self.headers["Content-Length"]))
        plan = self.server.plan
        try:
            item = plan.get_nowait()
        except Empty:
            item = None
        if isinstance(item, threading.Event):
            item.wait(70)
            item = None
        uid = uuid.uuid4().hex
        if isinstance(item, dict):
            out = dict(
                type="function_call",
                name="exec_command",
                id="fc_" + uid,
                call_id="call_" + uid,
                arguments=json.dumps(item),
            )
        else:
            out = dict(
                type="message",
                role="assistant",
                phase="final_answer",
                id="msg_" + uid,
                content=[dict(type="output_text", text=item or "ACK")],
            )
        response = {"id": "resp_" + uid}
        events = [
            dict(type="response.created", response=response),
            dict(type="response.output_item.done", output_index=0, item=out),
            dict(type="response.completed", response=dict(response, status="completed", output=[out])),
        ]
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for event in events:
                self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
        except (BrokenPipeError, ConnectionResetError):
            pass  # Interrupted turn.


class Lab:
    def __init__(self, root):
        self.root = root
        self.cwd = root / "work"
        self.cwd.mkdir(exist_ok=True)
        self.home = root / "codex"
        self.home.mkdir(exist_ok=True)
        self.socket = root / "private.sock"
        self.url = f"unix://{self.socket}"
        self.env = dict(
            HOME=str(root),
            CODEX_HOME=str(self.home),
            PATH="/usr/bin",
            TERM="xterm-256color",
            SHELL="/bin/bash",
            LANG="C.UTF-8",
        )
        self.model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        self.model.plan = self.plan = SimpleQueue()
        threading.Thread(target=self.model.serve_forever, daemon=True).start()
        self.codex = str(Path(shutil.which("codex")).resolve(strict=True))
        self.clients = []
        self.server = None

    def configure(self):
        (self.home / "config.toml").write_text(f"""
default_permissions = ":workspace"
project_doc_max_bytes = 0
project_root_markers = []
model_provider = "local"
model = "gpt-6.2-sol"
model_reasoning_effort = "low"
approval_policy = "on-request"
check_for_update_on_startup = false
# Keep the private fixture from starting Git helpers to sync plugins.
features.plugins = false
features.apps = false
[model_providers.local]
name = "local"
base_url = "http://127.0.0.1:{self.model.server_port}/v1"
wire_api = "responses"
[projects."{self.cwd}"]
trust_level = "trusted"
""")

    def start(self):
        self.configure()
        self.socket.unlink(missing_ok=True)
        self.server = subprocess.Popen(
            [self.codex, "app-server", "--listen", self.url],
            cwd=self.cwd,
            env=self.env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
        )
        until(self.socket.exists)
        return self.client()

    def client(self):
        c = Client(self)
        self.clients.append(c)
        return c

    def hold(self):
        gate = threading.Event()
        self.plan.put(gate)
        return gate

    def stop(self):
        for c in self.clients:
            c.close()
        self.clients.clear()
        if self.server and self.server.poll() is None:
            self.server.terminate()
            try:
                self.server.wait(3)
            except subprocess.TimeoutExpired:
                self.server.kill()
                self.server.wait()


@contextmanager
def private(root=None):
    artifacts = Path(__file__).resolve().parents[2] / "artifacts"
    artifacts.mkdir(exist_ok=True)
    scratch = nullcontext(root) if root else tempfile.TemporaryDirectory(prefix="rig-cx-", dir=artifacts)
    with scratch as path:
        lab = Lab(Path(path))
        try:
            yield lab
        finally:
            lab.stop()
            lab.model.shutdown()
            lab.model.server_close()


def seeded(lab, client):
    """Give the terminal a named turn to recognize on first paint."""
    t = client.start(
        cwd=str(lab.cwd), sandbox="workspace-write", approvalPolicy="on-request", approvalsReviewer="user"
    )
    # Suppress the background title request so it cannot consume a planned reply.
    client.call("thread/name/set", threadId=t, name="fixture")
    client.call("turn/start", threadId=t, effort="low", **message("ready", str(uuid.uuid4())))
    assert client.wait("turn/completed", t)["params"]["turn"]["status"] == "completed"
    return t
