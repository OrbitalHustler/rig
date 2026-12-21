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
        marker = self.root / ".rig-profile.json"
        marker.write_text('{"version":"PRIVATE_SENTINEL"}')
        marker.chmod(0o600)
        before = snapshot()
        self.assertEqual(listing(1), {"error": "Cannot open profile"})
        self.assertEqual(snapshot(), before)
        marker.unlink()
        self.assertEqual(listing(0), {"conversations": []})

        wal = self.root / "pages.sqlite-wal"
        wal.write_bytes(b"private")
        before = snapshot()
        self.assertEqual(listing(1), {"error": "Cannot open profile"})
        self.assertEqual(snapshot(), before)
        wal.unlink()
        db = sqlite3.connect(self.db)
        self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone(), ("wal",))
        db.close()
        before = snapshot()
        self.assertEqual(set(before), {"pages.sqlite"})
        self.assertEqual(listing(1), {"error": "Cannot open profile"})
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

    def test_wait_receipt_requires_owner_and_saved_registration(self):
        worker, task, recipient, other, client = (str(uuid.uuid4()) for _ in range(5))
        link = dict(page=1, cwd="nodes/1", root="fixture", imported=False)
        pending = dict(worker=worker, task=task, coordinator=recipient, clientId=client,
                       executor=self.profile, deadlineMs=123456789, state="pending",
                       reason="registered", links=[dict(link, thread=str(uuid.uuid4()))
                                                  for _ in range(2)])
        record = self.root / f".wait-{worker}-{task}.json"
        claim = self.root / f".wake-{worker}-{task}.json"
        record.write_text(json.dumps(dict(pending, state="observed")))
        fd = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        owner = dict(profile=self.profile, pid=os.getpid(), fd=fd)
        with socket.socket(socket.AF_UNIX) as server:
            server.settimeout(5)
            server.bind("\0rig-wake-%s-%s" % tuple(self.profile["directory"]))
            server.listen()

            def exchange(reply, dest=None, code=1, binary=BIN / "rig"):
                args = [binary, "wake", "submit" if dest else "inspect", worker,
                        "--client-id", task]
                if dest:
                    args.extend(["--coordinator", dest, *self.args, "--timeout", "10"])
                else:
                    args.extend(self.args)
                with subprocess.Popen(args, env=self.env, stdout=subprocess.PIPE) as child:
                    peer, _ = server.accept()
                    with peer:
                        peer.settimeout(5)
                        request = json.loads(peer.makefile("rb").read())
                        self.assertEqual(request["start"], dict(coordinator=dest, seconds=10)
                                         if dest else None)
                        peer.sendall(json.dumps({"Ok": reply}).encode())
                    output, _ = child.communicate(timeout=5)
                    self.assertEqual(child.returncode, code, output)
                    result = json.loads(output)
                    if code:
                        self.assertEqual(set(result), {"error"})
                    return result

            exchange(pending, other)
            exchange([owner, pending], recipient)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            exchange([owner, pending])
            # Make this fixture the expected sibling to exercise correlation independently.
            cli = self.root / "rig"
            shutil.copy(BIN / "rig", cli)
            (self.root / "rig-core").symlink_to(sys.executable)

            def answer(wait, dest=None, code=1):
                return exchange([owner, wait], dest, code, cli)

            answer(pending, other)
            for field, value in dict(worker=other, task=other, coordinator=other, clientId=other,
                                     deadlineMs=1, links=pending["links"][::-1],
                                     executor=dict(self.profile, database=[0, 0])).items():
                with self.subTest(field=field):
                    answer(dict(pending, **{field: value}))
                    answer({k: v for k, v in pending.items() if k != field})
            self.assertEqual(answer(pending, recipient, 0)["state"], "observed")
            record.write_text(json.dumps(pending))
            claim.write_text(json.dumps(dict(worker=worker, task=task, coordinator=recipient,
                                             clientId=client, turn=str(uuid.uuid4()))))
            self.assertEqual(answer(pending, code=0)["state"], "uncertain")
            record.unlink()
            answer(pending, recipient)
            self.assertFalse(record.exists())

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
