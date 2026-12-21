"""Exercise the Linux public list protocol with no provider or desktop session."""
import array
import contextlib
import fcntl
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import sqlite3
import subprocess
import tempfile
import unittest

from status import BIN, identity


KEY = "aaaaaaaa-1111-2222-3333-444444444444"
THREAD = "bbbbbbbb-1111-2222-3333-444444444444"


def frame(value):
    data = json.dumps(value, separators=(",", ":")).encode()
    return len(data).to_bytes(2, "big") + data


def receive(peer):
    size = int.from_bytes(peer.recv(2, socket.MSG_WAITALL), "big")
    return json.loads(peer.recv(size, socket.MSG_WAITALL))


def prove(peer, *files, data=b"R"):
    rights = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", files))]
    peer.sendmsg([data], rights if files else [])
    peer.shutdown(socket.SHUT_WR)


class Listing(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name).resolve()
        self.db = self.root / "pages.sqlite"
        self.env = {"HOME": str(self.root), "PATH": "/usr/bin"}
        self.args = ["--profile", self.root]
        self.cli = [BIN / "rig", "conversation", "list", *self.args]
        subprocess.run([BIN / "rig-pages", self.db], env=self.env, input=b"",
                       check=True, timeout=5)
        self.profile = dict(path=str(self.root), directory=identity(self.root),
                            database=identity(self.db))
        self.address = "\0rig-read-%s-%s" % tuple(self.profile["directory"])
        self.request = dict(conversation_list_v1=self.profile)
        self.writer = sqlite3.connect(self.db, timeout=0)
        self.addCleanup(self.writer.close)
        self.writer.executescript("""
            INSERT INTO pages(id,token,title,body,deleted)
                VALUES(1,'a','Title','private',NULL),(2,'b','Deleted','private',1);
            INSERT INTO conversations(number,rig,page,cwd,account,root,session,nonce,provider)
                VALUES(1,'hidden',2,'','','','hidden',NULL,'codex'),
                      (2,'pending',1,'','','',NULL,NULL,'codex'),
                      (3,'other',1,'','','','other',NULL,'claude');
        """)

    def populate(self):
        with self.writer as db:
            db.execute("""INSERT INTO conversations(number,rig,page,cwd,account,root,session,provider)
                         VALUES(4,?,1,'','','',?,'codex')""", (KEY, THREAD))
        return dict(conversations=[dict(number=4, id=KEY, page=1, title="Title")])

    def listing(self, code=0):
        result = subprocess.run(self.cli, env=self.env, capture_output=True, timeout=6)
        self.assertEqual(result.returncode, code, result.stdout[:120])
        self.assertEqual(result.stderr, b"")
        value = json.loads(result.stdout)
        if code:
            self.assertEqual(set(value), {"error"})
            self.assertNotIn(b"Title", result.stdout)
        return value

    @contextlib.contextmanager
    def supervised(self, binary=BIN / "rig-core"):
        control, peer = socket.socketpair()
        with control, peer, subprocess.Popen(
            [binary, "supervised", *self.args], env=self.env, stdin=peer,
            stdout=subprocess.PIPE,
        ) as core:
            peer.close()
            try:
                control.settimeout(5)
                self.assertEqual(control.recv(1), b"1")
                yield core.pid, control
            finally:
                control.close()
                try:
                    self.assertEqual(core.wait(timeout=6), 0)
                except subprocess.TimeoutExpired:
                    core.kill()
                    raise

    @contextlib.contextmanager
    def core(self, binary=BIN / "rig-core"):
        with self.supervised(binary) as (pid, control):
            control.sendall(b"G")
            yield pid

    def connect(self, request=None):
        peer = socket.socket(socket.AF_UNIX)
        self.addCleanup(peer.close)
        peer.settimeout(5)
        peer.connect(self.address)
        data = frame(request or self.request)
        peer.sendall(data[:1])
        peer.sendall(data[1:])
        if request is None:
            owner = receive(peer)
            self.assertEqual(owner["profile"], self.profile)
            self.assertEqual(owner["pid"], self.pid)
        return peer

    def test_offline_online_and_restart(self):
        self.assertEqual(self.listing(), {"conversations": []})
        with self.core() as self.pid:
            self.assertEqual(self.listing(), {"conversations": []})
            expected = self.populate()
            self.assertEqual(self.listing(), expected)
            with self.writer as db:
                db.execute("CREATE TABLE conversation_names(rig,name)")
                db.execute("INSERT INTO conversation_names VALUES(?,'Worker')", (KEY,))
                db.execute("UPDATE pages SET title='New' WHERE id=1")
                self.assertEqual(self.listing(), expected)
            expected["conversations"][0].update(name="Worker", title="New")
            self.assertEqual(self.listing(), expected)
            with self.connect() as peer, self.db.open("rb") as file:
                prove(peer, file.fileno())
                reply = json.loads(peer.makefile("rb").read())
                self.assertEqual(reply["owner"]["pid"], self.pid)
                self.assertEqual(reply["conversation_list_v1"], expected)
        self.assertEqual(self.listing(), expected)
        with self.core() as self.pid:
            self.assertEqual(self.listing(), expected)
            held = self.connect()
        self.assertEqual(held.recv(1), b"")
        with self.core() as self.pid:
            self.assertEqual(self.listing(), expected)

    def page(self, op, **fields):
        result = subprocess.run([BIN / "rig-pages", self.db], env=self.env, timeout=6,
                                input=json.dumps(dict(id=1, op=op, **fields)).encode(),
                                capture_output=True, check=True)
        return json.loads(result.stdout)

    def test_pages_require_both_release_peer_and_writable_database(self):
        request = dict(pages=self.profile)
        with self.core() as self.pid, self.connect(request) as peer:
            self.assertEqual(peer.recv(1), b"")
            self.assertEqual(self.page("list")["value"]["tree"]["pages"][0]["body"], "private")
            self.db.chmod(0o400)
            try:
                self.assertTrue(self.page("create", token="denied")["error"])
            finally:
                self.db.chmod(0o600)

        # Stand in for the release sibling only in this disposable copy.
        binary = self.root / "rig-core"
        shutil.copy(BIN / "rig-core", binary)
        (self.root / "rig-pages").symlink_to(sys.executable)
        wrong = self.root / "wrong"
        wrong.write_bytes(self.db.read_bytes())

        def submit(payload, *files):
            with self.connect(request) as peer:
                self.assertEqual(receive(peer)["pid"], self.pid)
                data = json.dumps(payload).encode()
                peer.sendall(len(data).to_bytes(4, "big") + data)
                prove(peer, *files)
                return peer.makefile("rb").read()

        with self.core(binary) as self.pid, self.db.open("r+b") as db:
            create = dict(op="create", token="authorized")
            self.assertEqual(submit(create), b"")
            for path, mode in [(wrong, "r+b"), (self.db, "rb")]:
                with path.open(mode) as file:
                    self.assertEqual(submit(create, file.fileno()), b"")
            self.assertEqual(submit(dict(op="conversation", page=1,
                                         request=dict(action="list")), db.fileno()), b"")
            self.assertEqual(self.writer.execute("SELECT count(*) FROM pages").fetchone(), (2,))
            self.assertEqual(json.loads(submit(create, db.fileno()))[1]["id"], 3)

    def test_page_handoff_and_large_notes(self):
        with contextlib.ExitStack() as stack:
            fd = os.open(self.root, os.O_DIRECTORY)
            stack.callback(os.close, fd)
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.assertTrue(self.page("create", token="locked")["error"])
        with self.core() as self.pid:
            body = "λ" * 600000
            self.assertIsNone(self.page("save", page=dict(id=1, title="Big", body=body))["value"])
            self.assertEqual(self.page("summaries")["value"]["pages"][0]["body"], body)
            self.assertEqual(self.page("create", token="nested", parent=1)["value"]["id"], 3)
        self.assertEqual(self.page("list")["value"]["tree"]["pages"][1]["parent"], 1)

    def test_pages_wait_for_startup_admission(self):
        with self.supervised() as (_, control):
            self.assertTrue(self.page("create", token="early")["error"])
            control.sendall(b"G")
            self.assertEqual(self.page("create", token="ready")["value"]["id"], 3)

    def test_same_user_needs_read_proof(self):
        expected = self.populate()
        with self.core() as self.pid, self.db.open("rb") as file:
            self.assertEqual(self.listing(), expected)
            self.db.chmod(0)
            try:
                self.assertEqual(self.listing(1), {"error": "Cannot open profile"})
            finally:
                self.db.chmod(0o600)
            wrong = self.root / "copy"
            wrong.write_bytes(self.db.read_bytes())
            for path, flags in [(wrong, os.O_RDONLY), (self.db, os.O_PATH),
                                (self.db, os.O_WRONLY), (self.root, os.O_RDONLY)]:
                fd = os.open(path, flags)
                try:
                    with self.connect() as peer:
                        prove(peer, fd)
                        self.assertEqual(peer.recv(1), b"")
                finally:
                    os.close(fd)
            for count in [0, 2, 4]:
                with self.connect() as peer:
                    prove(peer, *([file.fileno()] * count))
                    self.assertEqual(peer.recv(1), b"")
            with self.connect() as peer:
                prove(peer, file.fileno(), data=b"RX")
                self.assertEqual(peer.recv(1), b"")
            for bad in [dict(op="send"), dict(self.request, extra=True),
                        dict(conversation_list_v1=dict(self.profile, database=[0, 0]))]:
                with self.connect(bad) as peer:
                    self.assertEqual(peer.recv(1), b"")
            self.assertEqual(self.listing(), expected)
            self.db.rename(self.root / "original")
            wrong.rename(self.db)
            self.listing(1)

    def test_disappearing_impostor_cannot_redirect_a_save(self):
        with socket.socket(socket.AF_UNIX) as server:
            server.settimeout(5)
            server.bind(self.address)
            server.listen()
            with subprocess.Popen([BIN / "rig-pages", self.db], env=self.env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
                child.stdin.write(b'{"id":1,"op":"create","token":"impostor"}\n')
                child.stdin.flush()
                peer, _ = server.accept()
                with peer:
                    server.close()
                    peer.settimeout(5)
                    self.assertEqual(peer.recv(1), b"")
                output, _ = child.communicate(timeout=5)
                self.assertTrue(json.loads(output)["error"])
        self.assertEqual(self.writer.execute("SELECT count(*) FROM pages").fetchone(), (2,))

    def test_false_owner_never_gets_rights(self):
        expected = self.populate()
        fd = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.listing(1)
        with socket.socket(socket.AF_UNIX) as server:
            server.settimeout(5)
            server.bind(self.address)
            server.listen()
            owner = dict(pid=os.getpid(), profile=self.profile, fd=fd)
            for greeting in [owner, dict(owner, pid=0), dict(owner, fd=-1), None]:
                with subprocess.Popen(self.cli, env=self.env, stdout=subprocess.PIPE) as child:
                    peer, _ = server.accept()
                    with peer:
                        peer.settimeout(5)
                        self.assertEqual(receive(peer), self.request)
                        if greeting:
                            peer.sendall(frame(greeting))
                            self.assertEqual(peer.recvmsg(1, 128)[:2], (b"", []))
                        else:
                            fcntl.flock(fd, fcntl.LOCK_UN)
                    output, _ = child.communicate(timeout=6)
                    self.assertEqual(child.returncode, 1)
                    self.assertEqual(set(json.loads(output)), {"error"})
        self.assertEqual(self.listing(), expected)

    def test_silent_request_and_wake_separation(self):
        expected = self.populate()
        with self.core() as self.pid, socket.socket(socket.AF_UNIX) as silent:
            silent.settimeout(5)
            silent.connect(self.address)
            with socket.socket(socket.AF_UNIX) as wake:
                wake.settimeout(1)
                wake.connect("\0rig-wake-%s-%s" % tuple(self.profile["directory"]))
                wake.sendall(json.dumps(self.request, separators=(",", ":")).encode())
                wake.shutdown(socket.SHUT_WR)
                self.assertEqual(wake.recv(1), b"")
            self.assertEqual(self.listing(), expected)
            self.assertEqual(silent.recv(1), b"")

    def test_large_snapshot_and_stalled_reader(self):
        self.populate()
        with self.core() as self.pid, self.db.open("rb") as file:
            def title(text):
                with self.writer as db:
                    db.execute("UPDATE pages SET title=? WHERE id=1", (text,))
            title("x" * 700000)
            self.assertEqual(len(self.listing()["conversations"][0]["title"]), 700000)
            with self.connect() as peer:
                prove(peer, file.fileno())
                self.assertEqual(peer.recv(1), b"{")
                title("changed")
                status = subprocess.check_output([BIN / "rig", "core", "status", *self.args],
                                                 env=self.env, timeout=1)
                self.assertEqual(json.loads(status)["pid"], self.pid)
                with socket.socket(socket.AF_UNIX) as wake:
                    wake.settimeout(1)
                    wake.connect("\0rig-wake-%s-%s" % tuple(self.profile["directory"]))
                    wake.sendall(json.dumps(dict(profile=self.profile, worker=KEY,
                                                 task=THREAD)).encode())
                    wake.shutdown(socket.SHUT_WR)
                    self.assertEqual(json.loads(wake.makefile("rb").read()), {"Err": "Unknown wait"})
                self.assertEqual(self.listing()["conversations"][0]["title"], "changed")
            for text in ["x" * (1024**2 + 1), "\n" * (512 * 1024)]:
                title(text)
                self.listing(1)
            title("Title")
            wal = self.root / "pages.sqlite-wal"
            before = self.db.read_bytes()
            wal.write_bytes(b"stray")
            self.listing(1)
            self.assertEqual(self.db.read_bytes(), before)
            self.assertEqual(wal.read_bytes(), b"stray")
            self.assertFalse((self.root / "pages.sqlite-shm").exists())
            wal.unlink()


if __name__ == "__main__":
    unittest.main()
