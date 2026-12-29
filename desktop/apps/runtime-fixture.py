"""Temporary single-process app for the desktop runtime tests."""

import fcntl
import json
import os
import select
import socketserver
import sqlite3
import sys
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path

data = Path(os.environ["RIG_APP_DATA"])
lock = (data / "lock").open("a")
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
version = json.loads(Path("rig.json").read_text())["version"]
db = sqlite3.connect(data / "state.db")
db.execute("CREATE TABLE IF NOT EXISTS receipts (key TEXT PRIMARY KEY)")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/api/health":
            if version == "unhealthy":
                with db:
                    db.execute("INSERT INTO receipts VALUES ('candidate')")
                self.send_error(503)
                return
            if version == "hung":
                os.read(0, 1)
                return
        if self.path == "/crash":
            os._exit(1)
        if self.path.startswith("/add/"):
            with db:
                db.execute("INSERT OR IGNORE INTO receipts VALUES (?)", (self.path[5:],))
                if self.path == "/add/held":
                    (data / "writing").touch()
                    os.read(0, 1)
                    (data / "disconnected").touch()
                    deadline = time.monotonic() + 5
                    while not (data / "finish").exists():
                        if time.monotonic() > deadline:
                            raise TimeoutError()
                        time.sleep(0.01)
            if self.path == "/add/held":
                return
        keys = [key for (key,) in db.execute("SELECT key FROM receipts ORDER BY key")]
        self.send_response(200)
        self.end_headers()
        result = {"pid": os.getpid(), "data": str(data), "version": version, "keys": keys}
        self.wfile.write(json.dumps(result).encode())


with socketserver.UnixStreamServer(os.environ["RIG_APP_SOCKET"], Handler) as server:
    while 0 not in select.select([0, server], [], [])[0]:
        server.handle_request()
    if version == "stubborn":
        time.sleep(30)
db.close()
if version == "failed-exit":
    sys.exit(1)
