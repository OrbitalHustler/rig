"""Challenge the Linux owner probe with real peers and a disposable profile."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid
import unittest


BIN = Path(os.environ.get("CARGO_TARGET_DIR", "target")).resolve() / "debug"


def identity(path):
    info = path.stat()
    return [info.st_dev, info.st_ino]


class Status(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name).resolve()
        self.db = self.root / "pages.sqlite"
        self.db.touch()
        self.profile = dict(path=str(self.root), directory=identity(self.root),
                            database=identity(self.db))
        self.env = {"HOME": str(self.root), "PATH": "/usr/bin"}
        self.args = ["--profile", self.root]

    def probe(self):
        return subprocess.Popen(
            [BIN / "rig", "core", "status", *self.args], env=self.env, stdout=subprocess.PIPE,
        )

    def test_socket_alone_cannot_prove_ownership(self):
        fd = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        owner = dict(profile=self.profile, pid=os.getpid(), fd=fd)
        with socket.socket(socket.AF_UNIX) as server:
            server.settimeout(5)
            server.bind("\0rig-wake-%s-%s" % tuple(self.profile["directory"]))
            server.listen()
            for variant, error in (
                ("no lock", "Unverified core lock"),
                ("different pid", "Wrong core owner"),
                ("wrong database", "Wrong core owner"),
            ):
                with self.subTest(variant), self.probe() as child:
                    peer, _ = server.accept()
                    with peer:
                        peer.settimeout(5)
                        request = json.loads(peer.makefile("rb").read())
                        self.assertEqual(request, dict(op="status", profile=self.profile))
                        reply = owner.copy()
                        if variant == "different pid":
                            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                            reply["pid"] = child.pid
                        if variant == "wrong database":
                            reply["profile"] = dict(self.profile, database=[0, 0])
                        peer.sendall(json.dumps({"Ok": reply}).encode())
                    output, _ = child.communicate(timeout=5)
                    self.assertEqual(child.returncode, 1)
                    self.assertEqual(json.loads(output), {"error": error, "outcome": "notDispatched"})

    def test_foreground_exec_waits_for_offline_reader_and_preserves_pid(self):
        # A sidebar may still be reading the profile when Core restarts.
        reader = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, reader)
        fcntl.flock(reader, fcntl.LOCK_SH)
        with subprocess.Popen([BIN / "rig-core", "serve", *self.args],
                              env=self.env, stdout=subprocess.PIPE) as core:
            try:
                with self.assertRaises(subprocess.TimeoutExpired):
                    core.wait(timeout=.1)
                fcntl.flock(reader, fcntl.LOCK_UN)
                deadline = time.monotonic() + 5
                while True:
                    self.assertIsNone(core.poll())
                    self.assertLess(time.monotonic(), deadline)
                    with self.probe() as child:
                        output, _ = child.communicate(timeout=5)
                        if child.returncode == 0:
                            break
                    time.sleep(.01)
                self.assertEqual(Path(f"/proc/{core.pid}/exe").resolve(), BIN / "rig-core")
                self.assertEqual(json.loads(output), dict(profile=self.profile, pid=core.pid))
            finally:
                core.terminate()
                try:
                    core.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    core.kill()
                    raise
            self.assertEqual(core.returncode, 0)
            self.assertEqual(json.load(core.stdout), {"status": "stopped"})
        self.assertEqual(set(self.root.iterdir()), {self.db, self.root / ".control"})
        grant = self.root / ".control/write"
        self.assertEqual(grant.read_bytes(), b"")
        self.assertEqual(grant.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
