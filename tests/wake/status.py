"""Challenge the Linux owner probe with real peers and a disposable profile."""
import fcntl
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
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
                ("replacement", "Wait profile changed"),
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
                        if variant == "replacement":
                            self.db.rename(self.root / "original")
                            self.db.touch()
                        peer.sendall(json.dumps({"Ok": reply}).encode())
                    output, _ = child.communicate(timeout=5)
                    self.assertEqual(child.returncode, 1)
                    self.assertEqual(json.loads(output), {"error": error})

    def test_compatibility_exec_preserves_admission_and_pid(self):
        control, peer = socket.socketpair()
        with control, peer, subprocess.Popen(
            [BIN / "rig", "wake", "supervised", *self.args],
            env=self.env, stdin=peer, stdout=subprocess.PIPE,
        ) as core:
            peer.close()
            try:
                control.settimeout(5)
                self.assertEqual(control.recv(1), b"1")
                self.assertEqual(Path(f"/proc/{core.pid}/exe").resolve(), BIN / "rig-core")
                with self.probe() as child:
                    output, _ = child.communicate(timeout=6)
                    self.assertEqual(child.returncode, 1)
                    self.assertIn("error", json.loads(output))
                control.sendall(b"G")
                with self.probe() as child:
                    output, _ = child.communicate(timeout=5)
                    self.assertEqual(child.returncode, 0)
                    self.assertEqual(json.loads(output), dict(profile=self.profile, pid=core.pid))
            finally:
                control.close()
                try:
                    core.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    core.kill()
                    raise
            self.assertEqual(core.returncode, 0)
        self.assertEqual(list(self.root.iterdir()), [self.db])


if __name__ == "__main__":
    unittest.main()
