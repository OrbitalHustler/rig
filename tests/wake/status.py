"""Challenge the Linux owner probe with real peers and a disposable profile."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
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

    def test_local_list_refuses_invalid_profiles_without_side_effects(self):
        subprocess.run([BIN / "rig-core", "bridge", self.db], env=self.env, input=b"",
                       check=True, timeout=5)

        def listing(code):
            result = subprocess.run([BIN / "rig", "conversation", "list", *self.args],
                                    env=self.env, capture_output=True, timeout=5)
            self.assertEqual(result.returncode, code)
            self.assertEqual(result.stderr, b"")
            return json.loads(result.stdout)

        def snapshot():
            return {p.name: p.read_bytes() for p in self.root.iterdir()}

        self.assertEqual(listing(0), {"conversations": []})
        db = sqlite3.connect(self.db)
        self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone(), ("wal",))
        db.close()
        before = snapshot()
        self.assertEqual(set(before), {"pages.sqlite"})
        self.assertEqual(listing(1), {"error": "Cannot open profile", "outcome": "notDispatched"})
        self.assertEqual(snapshot(), before)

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

    def test_wait_inspection_and_replay_require_live_owner(self):
        worker, task, recipient, other, client = (str(uuid.uuid4()) for _ in range(5))
        link = dict(page=1, cwd="nodes/1", root="fixture", imported=False)
        observed = dict(worker=worker, task=task, coordinator=recipient, clientId=client,
                        executor=self.profile, deadlineMs=123456789, state="observed",
                        links=[dict(link, thread=str(uuid.uuid4())) for _ in range(2)])
        record = self.root / f".wait-{worker}-{task}.json"
        claim = self.root / f".wake-{worker}-{task}.json"
        record.write_text(json.dumps(observed))
        fd = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        owner = dict(profile=self.profile, pid=os.getpid(), fd=fd)
        with socket.socket(socket.AF_UNIX) as server:
            server.settimeout(5)
            server.bind("\0rig-wake-%s-%s" % tuple(self.profile["directory"]))
            server.listen()

            def exchange(binary, dest=None, task_id=task, code=1, disconnect=False):
                args = [binary, "wake", "submit" if dest else "inspect", worker,
                        "--client-id", task_id]
                if dest:
                    args.extend(["--coordinator", dest, *self.args, "--timeout", "10"])
                else:
                    args.extend(self.args)
                with subprocess.Popen(args, env=self.env, stdout=subprocess.PIPE) as child:
                    peer, _ = server.accept()
                    with peer:
                        peer.settimeout(5)
                        self.assertEqual(json.loads(peer.makefile("rb").read()),
                                         dict(op="status", profile=self.profile))
                        if not disconnect:
                            peer.sendall(json.dumps({"Ok": owner}).encode())
                    output, _ = child.communicate(timeout=5)
                    self.assertEqual(child.returncode, code, output)
                    result = json.loads(output)
                    if code:
                        self.assertEqual(result.pop("outcome"), "notDispatched")
                        self.assertEqual(set(result), {"error"})
                    return result

            cli = self.root / "rig"
            shutil.copy(BIN / "rig", cli)
            (self.root / "rig-core").symlink_to(sys.executable)
            self.assertEqual(exchange(cli, recipient), {"error": "Unverified core lock"})
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(exchange(BIN / "rig"), {"error": "Wrong peer executable"})
            exchange(cli, recipient, disconnect=True)
            self.assertEqual(exchange(cli, task_id=other), {"error": "Unknown wait"})
            self.assertEqual(exchange(cli, other), {"error": "Coordinator changed"})
            self.assertEqual(exchange(cli, code=0), observed)
            self.assertEqual(exchange(cli, recipient, code=0), observed)
            record.write_text(json.dumps(dict(observed, state="pending", reason="registered")))
            claim.write_text(json.dumps(dict(worker=worker, task=task, coordinator=recipient,
                                             clientId=client, turn=str(uuid.uuid4()))))
            self.assertEqual(exchange(cli, code=0)["state"], "uncertain")

    def test_foreground_exec_waits_for_offline_reader_and_preserves_pid(self):
        # An offline editor may still be reading the sequence when Core restarts.
        reader = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, reader)
        fcntl.flock(reader, fcntl.LOCK_SH)
        with subprocess.Popen([BIN / "rig", "wake", "serve", *self.args],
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
        self.assertEqual(list(self.root.iterdir()), [self.db])


if __name__ == "__main__":
    unittest.main()
