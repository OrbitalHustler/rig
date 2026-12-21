"""Exercise the Linux public list protocol with no provider or desktop session."""
import array
import contextlib
import fcntl
import json
import os
from pathlib import Path
import resource
import shutil
import signal
import time
import socket
import sys
import sqlite3
import subprocess
import tempfile
import unittest
import uuid

from status import BIN, identity


KEY = "aaaaaaaa-1111-2222-3333-444444444444"
THREAD = "bbbbbbbb-1111-2222-3333-444444444444"


def request(**header):
    return dict(id=str(uuid.uuid4()), header=header)


def frame(value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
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
        subprocess.run([BIN / "rig-core", "bridge", self.db], env=self.env, input=b"",
                       check=True, timeout=5)
        self.profile = dict(path=str(self.root), directory=identity(self.root),
                            database=identity(self.db))
        self.address = "\0rig-read-%s-%s" % tuple(self.profile["directory"])
        self.request = request(conversation_list_v1=self.profile)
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
            self.assertEqual(set(value), {"error", "outcome"})
            self.assertEqual(value["outcome"], "notDispatched")
            self.assertNotIn(b"Title", result.stdout)
        return value

    @contextlib.contextmanager
    def core(self, binary=BIN / "rig-core"):
        with subprocess.Popen([binary, "serve", *self.args], env=self.env,
                              stdout=subprocess.PIPE) as core:
            try:
                deadline = time.monotonic() + 5
                while True:
                    self.assertIsNone(core.poll())
                    self.assertLess(time.monotonic(), deadline)
                    with socket.socket(socket.AF_UNIX) as probe:
                        if probe.connect_ex(self.address) == 0:
                            break
                    time.sleep(.01)
                yield core.pid
            finally:
                core.terminate()
                try:
                    self.assertEqual(core.wait(timeout=6), 0)
                except subprocess.TimeoutExpired:
                    core.kill()
                    raise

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

    def test_bridge_bootstrap_and_json_lines(self):
        directory = self.root / "profile with spaces"
        directory.mkdir()
        db = directory / "pages.sqlite"
        lines = subprocess.check_output(
            [BIN / "rig-core", "bridge", db], env=self.env, timeout=5,
            input=b'{"id":1,"op":"list"}\n{"id":2,"op":"snapshot"}\n').splitlines()
        self.assertEqual([json.loads(line)["id"] for line in lines], [1, 2])
        self.assertTrue(db.is_file())

    def prior_profile(self):
        base = self.writer.execute("""
            SELECT sql FROM sqlite_schema WHERE name IN
            ('pages','siblings','workspace','conversations') ORDER BY rowid
        """).fetchall()
        self.writer.close()
        self.db.unlink()
        with contextlib.closing(sqlite3.connect(self.db)) as db:
            for (statement,) in base:
                db.execute(statement)
            db.executescript("""
                ALTER TABLE pages DROP COLUMN revision;
                PRAGMA user_version=6;
                INSERT INTO pages(id,token,title,body,deleted)
                    VALUES(7,'saved','Title','λ',NULL),(8,'hidden','Other','hidden',1);
                CREATE TABLE conversation_names(rig TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
                INSERT INTO conversations(rig,page,cwd,account,root) VALUES('a',7,'nodes/7','test','root');
                INSERT INTO conversation_names VALUES('a','old label');
            """)

    def test_concurrent_upgrade_and_reopen(self):
        self.prior_profile()
        with contextlib.ExitStack() as stack:
            children = [stack.enter_context(subprocess.Popen(
                [BIN/"rig-core", "bridge", self.db], env=self.env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE)) for _ in range(6)]
            for child in children:
                child.stdin.write(b'{"id":1,"op":"list"}\n')
                child.stdin.flush()
            results = [json.loads(child.communicate(timeout=5)[0]) for child in children]
        self.assertEqual(results, [self.page("list")] * len(children))
        self.assertGreater(results[0]["value"]["tree"]["treeVersion"], 0)

    def test_restore_invalidates_revisions_and_tree(self):
        self.prior_profile()
        backup = self.root / "backup"
        shutil.copy(self.db, backup)
        def upgrade():
            initial = self.page("list")["value"]
            self.assertEqual(initial["rows"][0]["name"], "old label")
            page, = initial["tree"]["pages"]
            self.assertEqual(page["body"], "λ")
            self.assertTrue(1 < page["revision"] < 2**53)
            version = initial["tree"]["treeVersion"]
            self.assertTrue(0 < version < 2**53)
            created = self.page("create", treeVersion=version, token="new")["value"]["page"]
            self.assertEqual(created["revision"], page["revision"])
            return self.page("snapshot")["value"]
        first = upgrade()
        shutil.copy(backup, self.db)
        second = upgrade()
        self.assertNotEqual(first["tree"]["treeVersion"], second["tree"]["treeVersion"])
        for old in first["tree"]["pages"]:
            conflict = self.page("save", page=dict(old, body="stale"))["value"]
            self.assertEqual(conflict["status"], "conflict")
        self.assertEqual(self.page("create", token="bad", treeVersion=first["tree"]["treeVersion"])["value"],
                         dict(status="stale"))
        self.assertEqual(second, self.page("snapshot")["value"])
        page = second["tree"]["pages"][0]
        self.page("save", page=dict(page, body="edited"))
        reopened = self.page("list")["value"]
        self.assertEqual(reopened["sequence"], second["sequence"] + 1)
        self.assertEqual(reopened["tree"]["pages"][0], dict(page, body="edited", revision=page["revision"]+1))
        schema = [BIN / "rig-core", "schema"]
        self.assertEqual(subprocess.check_output(schema, env=self.env), b"7\n")
        before = self.db.read_bytes(), backup.read_bytes()
        copy = self.root / "restore-copy"
        shutil.copy(backup, copy)
        result = subprocess.check_output(schema + ["--prepare-restore", self.db, copy], env=self.env)
        self.assertEqual(json.loads(result), dict(added=[9], changed=[7], removed=[]))
        self.assertEqual(before, (self.db.read_bytes(), backup.read_bytes()))
        with contextlib.closing(sqlite3.connect(copy)) as db, db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (6,))
            db.execute("INSERT INTO pages(token) VALUES('on-six')")
            self.assertEqual(db.execute("SELECT id FROM pages WHERE token='on-six'").fetchone(), (10,))
        copy.unlink()
        shutil.copy(backup, copy)
        subprocess.check_output(schema + ["--prepare-restore", self.db, copy], env=self.env)
        shutil.copy(copy, self.db)
        restored = self.page("list")["value"]["tree"]
        created = self.page("create", treeVersion=restored["treeVersion"], token="on-seven")
        self.assertEqual(created["value"]["page"]["id"], 10)

    def test_late_bridge_cannot_bootstrap_but_owner_can(self):
        self.prior_profile()
        before = self.db.read_bytes()
        # A supervisor creates the child but exits before it can enter Rust.
        child = """import os,sys
sys.stdin.readline()
os.execv(sys.argv[1],sys.argv[1:])
"""
        supervisor = """import os,subprocess,sys
os.environ['RIG_EDITOR_PID']=str(os.getpid())
subprocess.Popen([sys.executable,'-c',*sys.argv[1:]])
os._exit(0)
"""
        with subprocess.Popen([sys.executable, "-c", supervisor, child, BIN/"rig-core",
                               "bridge", self.db, "--subscribe"], env=self.env,
                              stdin=subprocess.PIPE, stderr=subprocess.PIPE) as parent:
            self.assertEqual(parent.wait(timeout=3), 0)
            _, err = parent.communicate(b"go\n", timeout=5)
            self.assertIn(b"Editor exited", err)
        for path in [self.db, self.root/"missing"/"pages.sqlite"]:
            path.parent.mkdir(exist_ok=True)
            result = subprocess.run([BIN/"rig-core", "bridge", path, "--client"], env=self.env,
                                    input=b'{"id":1,"op":"list"}\n', capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root/"missing"/"pages.sqlite").exists())
        self.assertEqual(self.db.read_bytes(), before)
        with self.core():
            self.assertGreater(self.page("list")["value"]["tree"]["pages"][0]["revision"], 1)
        with contextlib.closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (7,))

    def test_copy_retry_keeps_later_edits(self):
        version = self.page("snapshot")["value"]["tree"]["treeVersion"]
        copy = dict(title="copy", body="λ\n")
        request = dict(token="copy", treeVersion=version, copy=copy)
        self.assertEqual(self.page("create", **dict(request, copy=dict(copy, title="x\ny")))["outcome"],
                         "rejected")
        saved = self.page("create", **request)["value"]
        self.assertEqual(saved["page"]["body"], copy["body"])
        self.assertEqual(saved["page"]["revision"], 1)
        self.page("save", page=dict(saved["page"], body="later"))
        self.assertEqual(self.page("create", **request)["value"], dict(status="stale"))
        moved = self.page("change", treeVersion=saved["tree"]["treeVersion"],
                          change=dict(kind="move", roots=[saved["page"]["id"]], parent=1))["value"]
        request["treeVersion"] = moved["tree"]["treeVersion"]
        retry = self.page("create", **request)["value"]
        self.assertEqual(retry["page"], dict(saved["page"], body="later", revision=2, parent=1))
        self.assertEqual(len(retry["tree"]["pages"]), 2)

    def test_initialized_bridge_reads_during_reserved_write(self):
        before = self.page("list")["value"]
        self.writer.execute("BEGIN IMMEDIATE")
        try:
            self.writer.execute("UPDATE pages SET body='pending' WHERE id=1")
            self.assertEqual(self.page("list")["value"], before)
            self.assertEqual(self.page("journalLinks", page=1)["value"],
                             dict(incoming=[], outgoing=[]))
        finally:
            self.writer.rollback()
        self.assertEqual(self.page("list")["value"], before)

    def test_helper_reads_require_an_owner_or_shared_lock(self):
        (self.root / ".codex").mkdir()
        lock = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, lock)
        self.db.chmod(0o400)
        original = self.db.read_bytes()

        def helpers(allowed):
            for args, expected in [(["--sidebar", self.db], {"rows": []}),
                                   (["--activity", self.db, "1"], {})]:
                result = subprocess.run([BIN / "rig-core", *args], env=self.env,
                                        capture_output=True, timeout=6)
                if allowed:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(json.loads(result.stdout), expected)
                else:
                    self.assertNotEqual(result.returncode, 0, args)
                    if args[0] == "--sidebar":
                        error = json.loads(result.stdout)
                        self.assertTrue(error["error"])
                        self.assertEqual(error["outcome"], "notDispatched")
                    else:
                        self.assertFalse(result.stdout)

        helpers(True)
        self.db.chmod(0)
        helpers(False)
        self.db.chmod(0o400)
        fcntl.flock(lock, fcntl.LOCK_EX)
        helpers(False)
        fcntl.flock(lock, fcntl.LOCK_UN)
        with self.core() as self.pid:
            helpers(True)
            self.db.chmod(0)
            helpers(False)
            self.db.chmod(0o400)
        helpers(True)
        self.assertEqual(self.db.read_bytes(), original)

    def test_core_recovers_interrupted_bridge_save_before_first_read(self):
        expected = self.populate()
        self.writer.close()
        size = self.db.stat().st_size

        def stop_on_growth():
            resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
            signal.signal(signal.SIGXFSZ, signal.SIG_DFL)

        page = dict(id=1, revision=1, title="incomplete", body="abc" * 200000)
        result = subprocess.run([BIN / "rig-core", "bridge", self.db], env=self.env,
                                input=json.dumps(dict(id=1, op="save", page=page)).encode(),
                                preexec_fn=stop_on_growth, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, -signal.SIGXFSZ)
        journal = self.root / "pages.sqlite-journal"
        self.assertTrue(journal.exists())
        with self.core():
            self.assertFalse(journal.exists())
            self.assertEqual(self.listing(), expected)

    def test_offline_online_and_restart(self):
        self.assertEqual(self.listing(), {"conversations": []})
        with self.core() as self.pid:
            self.assertEqual(self.listing(), {"conversations": []})
            expected = self.populate()
            self.assertEqual(self.listing(), expected)
            with self.writer as db:
                db.execute("INSERT INTO conversation_names VALUES(?,'Worker')", (KEY,))
                db.execute("UPDATE pages SET title='New' WHERE id=1")
                self.assertEqual(self.listing(), expected)
            expected["conversations"][0].update(name="Worker", title="New")
            self.assertEqual(self.listing(), expected)
            with self.connect() as peer, self.db.open("rb") as file:
                prove(peer, file.fileno())
                reply = json.loads(peer.makefile("rb").read())
                self.assertEqual(reply["owner"]["pid"], self.pid)
                self.assertEqual(reply["result"]["Ok"], expected)
        self.assertEqual(self.listing(), expected)
        with self.core() as self.pid:
            self.assertEqual(self.listing(), expected)
            held = self.connect()
        self.assertEqual(held.recv(1), b"")
        with self.core() as self.pid:
            self.assertEqual(self.listing(), expected)

    def page(self, op, **fields):
        result = subprocess.run([BIN / "rig-core", "bridge", self.db], env=self.env, timeout=6,
                                input=json.dumps(dict(id=1, op=op, **fields)).encode(),
                                capture_output=True, check=True)
        return json.loads(result.stdout)

    def test_subscription_proof_lost_reply_and_core_handoff(self):
        import select

        def event(child, expected):
            self.assertTrue(select.select([child.stdout], [], [], 1)[0])
            self.assertEqual(json.loads(child.stdout.readline()),
                             dict(event="change", sequence=expected))

        def snapshot():
            value = self.page("snapshot")["value"]
            self.assertNotIn("layout", value)
            return value

        def subscriber():
            child = subprocess.Popen([BIN / "rig-core", "bridge", self.db, "--subscribe"],
                                     env=dict(self.env, RIG_EDITOR_PID=str(os.getpid())), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     bufsize=0)
            self.addCleanup(child.communicate, timeout=3)
            return child

        prior = snapshot()
        draft = prior["tree"]["pages"][0]
        self.page("save", page=dict(draft, body="before attach"))
        child = subscriber()
        baseline = snapshot()
        event(child, baseline["sequence"])
        self.assertGreater(baseline["sequence"], prior["sequence"])
        self.assertEqual(baseline["tree"]["treeVersion"], prior["tree"]["treeVersion"])
        self.assertEqual(self.page("save", page=dict(draft, body="old"))["value"],
                         dict(status="conflict", page=baseline["tree"]["pages"][0]))
        with self.core() as self.pid:
            header = request(subscribe=self.profile)
            with self.connect(header) as peer:
                self.assertEqual(receive(peer)["pid"], self.pid)
                prove(peer)
                self.assertEqual(peer.recv(8), b"")
            with self.connect(header) as slow, self.db.open("rb") as proof:
                receive(slow)
                slow.sendmsg([b"R"], [(socket.SOL_SOCKET, socket.SCM_RIGHTS,
                                       array.array("i", [proof.fileno()]))])
                online = subscriber()
                event(online, baseline["sequence"])
                # Lose the writer's stdout before Core can return the receipt.
                with subprocess.Popen([BIN / "rig-core", "bridge", self.db], env=self.env,
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL) as writer:
                    writer.stdout.close()
                    writer.stdin.write(json.dumps(dict(id=1, op="create", token="once",
                        treeVersion=baseline["tree"]["treeVersion"])).encode())
                    writer.stdin.close()
                    self.assertNotEqual(writer.wait(timeout=4), 0)
                changed = snapshot()
                self.assertEqual(len(changed["tree"]["pages"]), 2)
                event(child, changed["sequence"])
                event(online, changed["sequence"])
        self.page("remember", layout=dict(tabs=[1], selected=1, collapsed=[]))
        offline = snapshot()
        event(online, offline["sequence"])
        self.assertEqual(changed["tree"], offline["tree"])
        with self.core():
            self.page("save", page=dict(offline["tree"]["pages"][0], body="restarted"))
            event(online, snapshot()["sequence"])

    def test_structure_stale_and_rollback(self):
        def tree():
            return self.page("snapshot")["value"]

        first = tree()
        version = first["tree"]["treeVersion"]
        def change(kind, **args):
            return self.page("change", treeVersion=version, change=dict(kind=kind, **args))["value"]

        stale = dict(status="stale")
        self.assertEqual(change("move", roots=[1], parent=999), stale)
        self.assertEqual(change("delete", roots=[1], expected=[1, 999]), stale)
        self.assertEqual(tree(), first)
        created = self.page("create", token="child", parent=1, treeVersion=version)["value"]
        self.assertEqual(created["status"], "changed")
        self.assertEqual(change("delete", roots=[1], expected=[1, 3]), stale)
        version = created["tree"]["treeVersion"]
        self.assertEqual(change("delete", roots=[1], expected=[1, 3])["tree"]["undo"], 1)

    def test_save_outcomes_and_exact_retry(self):
        draft = dict(id=1, revision=1, title="Saved", body="content")
        self.writer.executescript("""
            CREATE TABLE saves(page);
            CREATE TRIGGER saved AFTER UPDATE OF title,body ON pages
            BEGIN INSERT INTO saves VALUES(new.id); END;
        """)
        receipt = dict(status="saved", revision=2)
        for route in [self.core(), contextlib.nullcontext()]:
            with route:
                self.assertEqual(self.page("save", page=draft), dict(id=1, value=receipt))
                self.assertEqual(self.page("save", page=dict(draft, revision=2))["value"],
                                 dict(status="saved", revision=2))
                receipt["adopted"] = True
                self.assertEqual(self.page("save", page=dict(draft, title="x\ny")),
                                 dict(id=1, error=True, outcome="rejected"))
                self.assertEqual(self.page("save", page=dict(draft, id=2))["value"],
                                 dict(status="conflict", page=None))
        self.assertEqual(self.writer.execute("SELECT * FROM saves").fetchall(), [(1,)])

    def test_buffered_list_after_exit_and_replacement(self):
        expected = self.populate()
        fixture = self.root / "gate.so"
        gate = self.root / "armed"
        subprocess.run(["cc", "-shared", "-fPIC", "desktop/cut-receipt.c", "-o", fixture],
                       check=True, timeout=10)
        self.env.update(LD_PRELOAD=str(fixture), CUT_RECEIPT=str(gate))
        gate.write_text('"kind":"conversation_list_v1"')

        def stopped(pid):
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline:
                if "State:\tT" in Path(f"/proc/{pid}/status").read_text():
                    return
                time.sleep(.005)
            self.fail(f"{pid} did not stop")

        child = None
        try:
            with self.core() as pid:
                try:
                    child = subprocess.Popen(self.cli, env=self.env, stdout=subprocess.PIPE)
                    stopped(pid)
                    self.assertFalse(gate.exists())
                    child.send_signal(signal.SIGSTOP)
                    stopped(child.pid)
                finally:
                    os.kill(pid, signal.SIGCONT)
            with self.writer as db:
                db.execute("UPDATE pages SET title='replacement' WHERE id=1")
            with self.core():
                child.send_signal(signal.SIGCONT)
                out, _ = child.communicate(timeout=5)
                self.assertEqual(child.returncode, 0)
                self.assertEqual(json.loads(out), expected)
                self.assertEqual(self.listing()["conversations"][0]["title"], "replacement")
        finally:
            if child and child.poll() is None:
                child.kill()
                child.wait()

    def test_unconfirmed_save_never_reroutes(self):
        # A disposable sibling holds the real profile lock and accepts proof.
        # Control the exact bytes and EOF without altering production binaries.
        bridge = self.root / "fixture-client"
        shutil.copy(BIN / "rig-core", bridge)
        (self.root / "rig-core").symlink_to(sys.executable)
        lock = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, lock)
        fcntl.flock(lock, fcntl.LOCK_EX)
        owner = dict(pid=os.getpid(), profile=self.profile, fd=lock)
        draft = dict(id=1, revision=1, title="attempt", body="private")
        seen = set()
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(self.address)
            server.listen()
            server.settimeout(5)
            for fault in ["greeting", "spelling", "empty", "prefix", "id", "kind", "owner",
                          "rejection", "timeout", "valid"]:
                with self.subTest(fault=fault), subprocess.Popen(
                    [bridge, "bridge", self.db], env=self.env, stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                ) as child:
                    child.stdin.write(json.dumps(dict(id=17, op="save", page=draft)).encode()+b"\n")
                    child.stdin.flush()
                    peer, _ = server.accept()
                    with peer:
                        peer.settimeout(5)
                        req = receive(peer)
                        self.assertNotIn(req["id"], seen)
                        seen.add(req["id"])
                        alias = dict(owner, profile=dict(self.profile, path=str(self.root)+"/."))
                        if fault == "greeting":
                            peer.sendall(frame(alias))
                            self.assertEqual(peer.recvmsg(1, 128)[:2], (b"", []))
                            out, _ = child.communicate(timeout=5)
                            self.assertEqual(json.loads(out), dict(id=17, error=True, outcome="notDispatched"))
                            continue
                        peer.sendall(frame(owner))
                        size = int.from_bytes(peer.recv(4, socket.MSG_WAITALL), "big")
                        self.assertEqual(json.loads(peer.recv(size, socket.MSG_WAITALL))["op"], "save")
                        data, rights, _, _ = peer.recvmsg(1, 128)
                        self.assertEqual(data, b"R")
                        (level, kind, proof), = rights
                        fd, = array.array("i", proof)
                        os.close(fd)
                        self.assertEqual((level, kind), (socket.SOL_SOCKET, socket.SCM_RIGHTS))
                        self.assertEqual(peer.recv(1), b"")
                        receipt = dict(id=req["id"], owner=owner, kind="save", result=dict(Ok=dict(status="saved", revision=2)))
                        if fault == "spelling":
                            receipt.update(owner=alias)
                        if fault == "id":
                            receipt.update(id=str(uuid.uuid4()))
                        if fault == "kind":
                            receipt.update(kind="remember")
                        if fault == "owner":
                            receipt.update(owner=dict(owner, fd=lock+1))
                        if fault == "rejection":
                            receipt.update(result=dict(Err="InvalidTitle"))
                        encoded = frame(receipt)[2:]
                        peer.sendall({"empty": b"", "prefix": encoded[:-1]}.get(fault, encoded))
                        if fault != "timeout":
                            peer.shutdown(socket.SHUT_WR)
                        out, _ = child.communicate(timeout=6)
                        expected = dict(id=17, value=receipt["result"]["Ok"]) if fault == "valid" else dict(
                            id=17, error=True, outcome="unknown")
                        self.assertEqual(json.loads(out), expected)
                        self.assertEqual(child.returncode, 0)
            server.setblocking(False)
            with self.assertRaises(BlockingIOError):
                server.accept()
        self.assertEqual(self.writer.execute("SELECT title FROM pages WHERE id=1").fetchone(), ("Title",))

    def submit(self, payload, *files, route="pages"):
        with self.connect(request(**{route: self.profile})) as peer:
            self.assertEqual(receive(peer)["pid"], self.pid)
            data = payload if isinstance(payload, bytes) else frame(payload)[2:]
            peer.sendall(len(data).to_bytes(4, "big") + data)
            prove(peer, *files)
            return peer.makefile("rb").read()

    def test_private_read_peer_proof_and_binding_scope(self):
        self.populate()
        other = str(uuid.uuid4())
        second = str(uuid.uuid4())
        with self.writer as db:
            db.execute("UPDATE conversations SET cwd='nodes/1' WHERE rig=?", (KEY,))
            db.execute("INSERT INTO pages(id,token,title) VALUES(3,'three','Other')")
            db.execute("""INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
                       VALUES(?,3,'nodes/3','','',?,'codex')""", (other, second))
        binary = self.root / "fixture-server"
        shutil.copy(BIN / "rig-core", binary)
        binding = dict(Binding=dict(key=KEY))
        activity = dict(Activity=dict(page=1, root=""))
        with self.core() as self.pid, self.connect(request(read=self.profile)) as peer:
            self.assertFalse(peer.recv(1))
        sibling = self.root / "rig"
        sibling.symlink_to(sys.executable)
        with self.core(binary) as self.pid, self.db.open("rb") as file:
            def read(query):
                result = self.submit(query, file.fileno(), route="read")
                return result and json.loads(result)["result"]["Ok"]

            self.assertFalse(self.submit(binding, route="read"))
            with binary.open("rb") as wrong:
                self.assertFalse(self.submit(binding, wrong.fileno(), route="read"))
            self.assertFalse(read(activity))
            self.assertFalse(read("Sidebar"))
            self.assertFalse(read(dict(op="create", token="wrong")))
            self.assertEqual(read(binding)["Binding"]["thread"], THREAD)
            pair = dict(Pair=dict(worker=other, coordinator=KEY))
            self.assertEqual([link["page"] for link in read(pair)["Pair"]], [3, 1])
            caller = dict(root="", thread=THREAD, worker=None)
            self.assertEqual(read(dict(Caller=caller))["Caller"]["id"], KEY)
            refused = self.submit(dict(Caller=dict(caller, worker=other)), file.fileno(), route="read")
            self.assertEqual(json.loads(refused)["result"], {"Err": "Delegate within the same page"})
        sibling.unlink()
        (self.root / "rig-core").symlink_to(sys.executable)
        with self.core(binary) as self.pid, self.db.open("rb") as file:
            self.assertFalse(read(binding))
            self.assertFalse(read(pair))
            self.assertFalse(read(dict(Caller=dict(root="", thread=second, worker=None))))
            self.assertEqual(read("Sidebar"), {"Sidebar": []})
            self.assertEqual(read(activity)["Activity"][0]["key"], KEY)

    def wake_pair(self):
        self.populate()
        other = str(uuid.uuid4())
        (self.root / "nodes/1").mkdir(parents=True)
        with self.writer as db:
            db.execute("UPDATE conversations SET cwd='nodes/1' WHERE rig=?", (KEY,))
            db.execute("""INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
                       VALUES(?,1,'nodes/1','','',?,'codex')""", (other, str(uuid.uuid4())))
        return other

    def test_deleted_conversation_page_online_and_offline(self):
        worker = self.wake_pair()
        codex = self.root / ".codex"
        codex.mkdir()
        self.env.update(CODEX_THREAD_ID=THREAD, CODEX_SESSION_ID=THREAD)
        with self.writer as db:
            db.execute("UPDATE conversations SET root=? WHERE provider='codex'", (str(codex),))
            db.execute("INSERT INTO pages(id,token,title) VALUES(3,'parent','Parent'),(4,'next','Next')")
            db.execute("UPDATE pages SET parent_id=3 WHERE id=1")

        def run(*args, code=0):
            result = subprocess.run([BIN / "rig", *args], cwd=self.root / "nodes/1", env=self.env,
                                    capture_output=True, input=b"test", timeout=6)
            self.assertEqual(result.returncode, code, (args, result.stdout))
            self.assertEqual(result.stderr, b"")
            reply = json.loads(result.stdout)
            if code:
                self.assertEqual(set(reply), {"error", "outcome"})
                self.assertEqual(reply["outcome"], "notDispatched")
            return reply

        def change(verb, page):
            version = run("page", "tree", *self.args)["treeVersion"]
            return run("page", verb, str(page), *self.args, "--tree-version", str(version))["undo"]

        before = self.listing()
        self.assertEqual([c["id"] for c in before["conversations"]], [KEY, worker])
        client = str(uuid.uuid4())
        for online in [False, True]:
            with self.subTest(online=online), self.core() if online else contextlib.nullcontext():
                self.assertEqual(change("delete", 3), 3)
                self.assertEqual(self.listing(), {"conversations": []})
                self.assertEqual(change("delete", 4), 4)
                for verb, extra in [
                    ("turns", []), ("read", []), ("status", []), ("usage", []),
                    ("range", ["--from", "first", "--through", "last"]),
                    ("send", ["--client-id", client]), ("delegate", ["--client-id", client]),
                ]:
                    with self.subTest(verb=verb):
                        reply = run("conversation", verb, worker, *self.args, *extra, code=1)
                        self.assertIn("Page 1 is deleted", reply["error"])
                        self.assertIn("rig page restore 3", reply["error"])
                        self.assertIn("undo", reply["error"])
                for request_id in [worker, str(uuid.uuid4())]:
                    reply = run("conversation", "create", *self.args, "--page", "1",
                                "--request-id", request_id, code=1)
                    self.assertIn("Page 1 is deleted", reply["error"])
                self.assertIn("deleted", run("whoami", *self.args, code=1)["error"])
                missing = run("conversation", "read", str(uuid.uuid4()), *self.args, code=1)
                self.assertIn("No active conversation", missing["error"])
                self.assertEqual(change("restore", 4), 3)
                self.assertFalse(self.listing()["conversations"])
                self.assertEqual(change("restore", 3), 2)
                self.assertEqual(self.listing(), before)
                restored = run("conversation", "turns", worker, *self.args, code=1)
                self.assertIn("Codex daemon", restored["error"])
                unlinked = str(uuid.uuid4())
                self.env.update(CODEX_THREAD_ID=unlinked, CODEX_SESSION_ID=unlinked)
                self.assertIn("Expected one matching Rig conversation", run("whoami", *self.args, code=1)["error"])
                self.env.update(CODEX_THREAD_ID=THREAD, CODEX_SESSION_ID=THREAD)

    def test_submit_reports_unknown_only_after_publication(self):
        other = self.wake_pair()
        # Fail the CLI's file sync before publication, then the directory sync after.
        fixture = self.root / "fsync.so"
        subprocess.run(["cc", "-shared", "-fPIC", "-x", "c", "-", "-o", fixture],
                       check=True, input=b"""
            #include <errno.h>
            #include <stdlib.h>
            #include <sys/stat.h>
            #include <sys/syscall.h>
            #include <unistd.h>
            int fsync(int fd) {
                struct stat st;
                if (fstat(fd, &st) == 0 && !!S_ISDIR(st.st_mode) == !!getenv("FAIL_DIR")) {
                    errno = EIO;
                    return -1;
                }
                return syscall(SYS_fsync, fd);
            }
        """)
        task = str(uuid.uuid4())
        ids = [KEY, "--client-id", task]
        submit = [BIN / "rig", "wake", "submit", *ids, "--coordinator", other,
                  *self.args, "--timeout", "20"]
        with self.core():
            for code, outcome, extra in [(1, "notDispatched", {}), (2, "unknown", {"FAIL_DIR": "1"})]:
                result = subprocess.run(submit, env=dict(self.env, LD_PRELOAD=str(fixture), **extra),
                                        capture_output=True, timeout=5)
                self.assertEqual(result.returncode, code, result)
                self.assertEqual(result.stderr, b"")
                reply = json.loads(result.stdout)
                self.assertTrue(reply["error"])
                self.assertEqual(reply["outcome"], outcome)
                self.assertEqual((self.root / f".wait-{KEY}-{task}.json").exists(), code == 2)
            saved = subprocess.check_output([BIN / "rig", "wake", "inspect", *ids, *self.args],
                                            env=self.env, timeout=5)
            self.assertEqual(json.loads(saved)["task"], task)

    def test_registration_requires_caller_read_access(self):
        other, task = self.wake_pair(), str(uuid.uuid4())

        def args(client):
            return [KEY, "--client-id", client, "--coordinator", other, *self.args, "--timeout", "20"]

        submit = [BIN / "rig", "wake", "submit"]
        with self.core() as self.pid, self.connect() as held:
            with subprocess.Popen(submit + args(task), env=self.env, stdout=subprocess.PIPE) as child:
                with self.db.open("rb") as file:
                    prove(held, file.fileno())
                    self.assertTrue(json.loads(held.makefile("rb").read())["result"]["Ok"])
                out, _ = child.communicate(timeout=1.5)
                self.assertEqual(child.returncode, 0, out)
                wait = json.loads(out)
                self.assertEqual((wait["worker"], wait["task"], wait["coordinator"], wait["state"]),
                                 (KEY, task, other, "pending"))

            # Change only the database permission while owner status remains available.
            denied_task = str(uuid.uuid4())
            self.db.chmod(0)
            try:
                status = subprocess.check_output([BIN / "rig", "core", "status", *self.args],
                                                 env=self.env, timeout=5)
                self.assertEqual(json.loads(status)["pid"], self.pid)
                denied = subprocess.run(submit + args(denied_task), env=self.env,
                                        capture_output=True, timeout=5)
                self.assertEqual(denied.returncode, 1, denied)
                self.assertFalse((self.root / f".wait-{KEY}-{denied_task}.json").exists())
            finally:
                self.db.chmod(0o600)
            saved = subprocess.check_output(submit + args(denied_task), env=self.env, timeout=5)
            self.assertEqual(json.loads(saved)["task"], denied_task)

            # Restrict the CLI alone. chmod would deny Core's SQLite open too.
            restricted = [shutil.which("setpriv"), "--no-new-privs", "--landlock-access", "fs:read-file",
                          "--landlock-rule=path-beneath:read-file:/usr",
                          "--landlock-rule=path-beneath:read-file:/proc",
                          f"--landlock-rule=path-beneath:read-file:{BIN}"]
            denied_task = str(uuid.uuid4())
            with self.subTest("submit without database access"):
                denied = subprocess.run(restricted + submit + args(denied_task), env=self.env,
                                        capture_output=True, timeout=5)
                self.assertEqual(denied.returncode, 1, denied)
                self.assertEqual(set(json.loads(denied.stdout)), {"error", "outcome"})
                # A lost receipt alone does not prove registration was refused.
                self.assertFalse((self.root / f".wait-{KEY}-{denied_task}.json").exists())
        lock = os.open(self.root, os.O_DIRECTORY)
        self.addCleanup(os.close, lock)
        fcntl.flock(lock, fcntl.LOCK_EX)
        # Reconcile a Core registration from the foreground. Its saved executor
        # must not grant this process the in-Core reader.
        cli = self.root / "rig"
        shutil.copy(BIN / "rig", cli)
        (self.root / "rig-core").symlink_to(sys.executable)
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(self.address)
            server.listen()
            server.settimeout(3)
            with subprocess.Popen([cli, "wake", "reconcile", KEY, "--client-id", task, *self.args],
                                  env=self.env, stdout=subprocess.PIPE) as child:
                peer, _ = server.accept()
                with peer:
                    peer.settimeout(3)
                    self.assertEqual(receive(peer)["header"], {"read": self.profile})
                    peer.sendall(frame(dict(pid=os.getpid(), profile=self.profile, fd=lock)))
                    size = int.from_bytes(peer.recv(4, socket.MSG_WAITALL), "big")
                    self.assertEqual(json.loads(peer.recv(size, socket.MSG_WAITALL)),
                                     {"Pair": dict(worker=KEY, coordinator=other)})
                    self.assertEqual(peer.recv(1), b"R")
                out, _ = child.communicate(timeout=5)
                self.assertEqual(json.loads(out)["state"], "pending")
        fresh = str(uuid.uuid4())
        result = subprocess.run([BIN / "rig", "wake", *args(fresh)], env=self.env,
                                capture_output=True, timeout=3)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertFalse((self.root / f".wait-{KEY}-{fresh}.json").exists())

    def test_pages_require_both_release_peer_and_writable_database(self):
        header = request(pages=self.profile)
        with self.core() as self.pid, self.connect(header) as peer:
            self.assertEqual(peer.recv(1), b"")
            self.assertEqual(self.page("list")["value"]["tree"]["pages"][0]["body"], "private")
            self.db.chmod(0o400)
            try:
                self.assertTrue(self.page("create", token="denied")["error"])
            finally:
                self.db.chmod(0o600)

        # Stand in for the release sibling only in this disposable copy.
        binary = self.root / "fixture-server"
        shutil.copy(BIN / "rig-core", binary)
        (self.root / "rig-core").symlink_to(sys.executable)
        wrong = self.root / "wrong"
        wrong.write_bytes(self.db.read_bytes())

        with self.core(binary) as self.pid, self.db.open("r+b") as db:
            create = dict(op="create", token="authorized", parent=None)
            self.assertEqual(self.submit(create), b"")
            for path, mode in [(wrong, "r+b"), (self.db, "rb")]:
                with path.open(mode) as file:
                    self.assertEqual(self.submit(create, file.fileno()), b"")
            self.assertEqual(self.submit(dict(op="conversation", page=1,
                                         request=dict(action="list")), db.fileno()), b"")
            self.assertEqual(self.writer.execute("SELECT count(*) FROM pages").fetchone(), (2,))
            self.assertEqual(json.loads(self.submit(create, db.fileno()))["result"]["Ok"]["id"], 3)

    def test_online_command_and_stale_desktop_save(self):
        start = self.page("snapshot")["value"]
        draft = start["tree"]["pages"][0]
        binary = self.root / "rig-core"
        shutil.copy(BIN / "rig-core", binary)
        (self.root / "rig").symlink_to(sys.executable)
        append = dict(op="command", command=dict(Append=dict(id=1, body=" λ\n")))
        self.assertTrue(self.page(**append)["error"])
        with self.core(binary) as self.pid, self.db.open("r+b") as proof:
            with self.db.open("rb") as reader:
                self.assertFalse(self.submit(append, reader.fileno()))
            page = json.loads(self.submit(append, proof.fileno()))["result"]["Ok"]
            self.assertEqual(page, dict(draft, revision=2, body="private λ\n"))
            stale = dict(op="command", command=dict(Write=dict(
                id=1, revision=1, title=None, body=page["body"])))
            self.assertEqual(json.loads(self.submit(stale, proof.fileno()))["result"]["Ok"],
                             dict(status="stale"))
        self.assertEqual(self.page("save", page=dict(draft, body="desktop"))["value"],
                         dict(status="conflict", page=page))
        self.assertEqual(self.page("snapshot")["value"]["tree"]["pages"], [page])

    def test_internal_storage_requires_the_right_client(self):
        self.writer.execute("DELETE FROM conversations")
        self.writer.commit()
        preview = dict(key=KEY, page=1, cwd=str(self.root / "nodes/1"),
                       profile=dict(provider="codex", root="synthetic"))
        reserve = dict(op="state", request=dict(Reserve=dict(
            preview=preview, origin=dict(Cli=dict(name=None)))))
        self.assertTrue(self.page(**reserve)["error"])
        binary = self.root / "fixture-server"
        shutil.copy(BIN / "rig-core", binary)
        (self.root / "rig").symlink_to(sys.executable)

        with self.core(binary) as self.pid, self.db.open("r+b") as db:
            with self.db.open("rb") as reader:
                self.assertEqual(self.submit(reserve, reader.fileno()), b"")
            self.assertEqual(self.submit(dict(op="create", token="denied", parent=None), db.fileno()), b"")
            self.assertEqual(self.writer.execute("SELECT count(*) FROM pages").fetchone(), (2,))
            proof = db.fileno()
            for origin, provider in [
                (dict(Desktop=dict(acknowledged=[])), preview["profile"]),
                (dict(Cli=dict(name=None)), dict(provider="claude", name="demo", root="fixture")),
            ]:
                wrong = dict(Reserve=dict(preview=dict(preview, profile=provider), origin=origin))
                self.assertFalse(self.submit(dict(op="state", request=wrong), proof))
            self.assertFalse(self.submit(dict(op="state", request="Rows"), proof))
            self.assertFalse(self.submit(frame(reserve)[2:-1], proof))

            def reserve_cli(key, name):
                request = dict(Reserve=dict(preview=dict(preview, key=key), origin=dict(Cli=dict(name=name))))
                return self.submit(dict(op="state", request=request), proof)

            def inspect(key):
                return self.submit(dict(op="state", request=dict(Inspect=dict(page=1, key=key))), proof)

            for key in [KEY, None]:
                self.assertIs(json.loads(inspect(key))["result"]["Ok"], False)
            label = "界" * 93 + "  é"
            self.assertEqual(json.loads(reserve_cli(KEY, label))["result"]["Ok"], "Fresh")
            self.assertIs(json.loads(inspect(KEY))["result"]["Ok"], True)
            self.assertEqual(json.loads(reserve_cli(KEY, "Changed"))["result"]["Ok"], "Existing")
            self.assertEqual(json.loads(self.submit(reserve, proof))["result"]["Ok"], "Existing")
            self.assertEqual(self.writer.execute("SELECT rig,name FROM conversation_names").fetchall(), [(KEY, label)])

            def bind(key, session):
                return self.submit(dict(op="state", request=dict(Bind=dict(provider="codex", key=key, session=session))), proof)

            for _ in range(2):
                self.assertIsNone(json.loads(bind(KEY, THREAD))["result"]["Ok"])
            self.assertFalse(bind(KEY, str(uuid.uuid4())))
        self.assertEqual([r["id"] for r in self.listing()["conversations"]], [KEY])

        # The same valid receipt is private to the CLI sibling.
        worker, session, client = (str(uuid.uuid4()) for _ in range(3))
        cwd = self.root / "nodes/1"
        cwd.mkdir(parents=True)
        with self.writer as writer:
            writer.execute("""INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
                              VALUES(?,1,'nodes/1','Local','synthetic',?,'codex')""", (worker, session))
        delegate = dict(coordinator=KEY, worker=worker, client=client)
        payload = dict(op="state", request=dict(Delegate=delegate))
        (self.root / "rig").unlink()
        (self.root / "rig-core").symlink_to(sys.executable)
        with self.core(binary) as self.pid, self.db.open("r+b") as db:
            self.assertFalse(self.submit(reserve, db.fileno()))
            self.assertFalse(self.submit(payload, db.fileno()))
            self.assertTrue(self.submit(dict(op="state", request="Rows"), db.fileno()))
        self.assertIsNone(self.writer.execute(
            "SELECT client FROM delegations").fetchone())
        (self.root / "rig-core").unlink()
        (self.root / "rig").symlink_to(sys.executable)
        with self.core(binary) as self.pid, self.db.open("r+b") as db:
            self.assertIsNone(json.loads(self.submit(payload, db.fileno()))["result"]["Ok"])
            delegate["client"] = str(uuid.uuid4())
            with self.writer as writer:
                writer.execute("UPDATE pages SET deleted=2 WHERE id=1")
            refused = json.loads(self.submit(payload, db.fileno()))["result"]
            self.assertEqual(set(refused), {"Err"})
            self.assertIn("Page 1 is deleted", refused["Err"])
        self.assertEqual(self.writer.execute("SELECT client FROM delegations").fetchall(), [(client,)])

    def test_pending_launch_ownership_across_restart(self):
        with self.writer as writer:
            writer.execute("DELETE FROM conversations")
            writer.execute("UPDATE pages SET deleted=NULL")
        binary = self.root / "fixture-server"
        shutil.copy(BIN / "rig-core", binary)
        cwd = str(self.root / "nodes/1")
        preview = dict(key=KEY, page=1, cwd=cwd, profile=dict(provider="codex", root="fixture"))
        reserve = dict(Reserve=dict(preview=preview, origin=dict(Cli=dict(name="Worker"))))
        claude, refused, session = (str(uuid.uuid4()) for _ in range(3))

        @contextlib.contextmanager
        def peer(name):
            sibling = self.root / name
            sibling.symlink_to(sys.executable)
            try:
                with self.core(binary) as self.pid, self.db.open("r+b") as db:
                    def state(**request):
                        result = self.submit(dict(op="state", request=request), db.fileno())
                        if "Inspect" in request:
                            return json.loads(result)["result"] if result else None
                        return json.loads(result)["result"]["Ok"] if result else False
                    yield state
            finally:
                sibling.unlink()

        def link(id):
            return dict(page=2, root="fixture", id=id, cwd=cwd, label="Original")

        def bind(provider, key, session):
            return dict(Bind=dict(provider=provider, key=key, session=session))

        with peer("rig-core") as state:
            self.assertEqual(state(Inspect=dict(page=1, key=None)), {"Ok": False})
            self.assertIsNone(state(Import=link(THREAD.upper())))
        with self.writer as writer:
            writer.execute("UPDATE pages SET deleted=1 WHERE id=2")
        with peer("rig") as state:
            other = dict(preview, key=THREAD, profile=dict(provider="codex", root="other"))
            collision = state(Reserve=dict(preview=other, origin=dict(Cli=dict(name="Conflict"))))
            self.assertIn("Refused", collision)
            self.assertEqual(state(**reserve), "Fresh")
            self.assertIs(state(**bind("codex", KEY, THREAD)), False)
        with peer("rig-core") as state:
            self.assertEqual(state(Inspect=dict(page=1, key=KEY)), {"Ok": True})
            self.assertIs(state(Discard=dict(key=KEY)), False)
            self.assertIs(state(**bind("claude", KEY, session)), False)
        with self.writer as writer:
            writer.execute("UPDATE pages SET deleted=NULL WHERE id=2")
            self.assertEqual(writer.execute("""SELECT session,name FROM conversations
                JOIN conversation_names USING(rig) ORDER BY number""").fetchall(),
                [(THREAD.upper(), "Original"), (None, "Worker")])
            writer.executemany("""INSERT INTO conversations(rig,page,cwd,account,root,provider)
                VALUES(?,2,'nodes/2','demo','fixture','claude')""", [(claude,), (refused,)])
        with peer("rig") as state:
            self.assertEqual(state(**reserve), "Existing")
            for provider in ["claude", "codex"]:
                self.assertIs(state(**bind(provider, claude, session)), False)
        with self.writer as writer:
            writer.execute("UPDATE pages SET deleted=1 WHERE id=1")
        with peer("rig-core") as state:
            self.assertIsNone(state(**bind("codex", KEY, session)))
            self.assertIs(state(Import=link(session)), False)
            self.assertIsNone(state(**bind("claude", claude, session)))
            self.assertIs(state(Discard=dict(key=claude)), False)
            self.assertIsNone(state(Discard=dict(key=refused)))
        with self.writer as writer:
            writer.execute("UPDATE pages SET deleted=NULL WHERE id=1")
            self.assertEqual(writer.execute("SELECT provider,session FROM conversations ORDER BY number").fetchall(),
                             [("codex", THREAD.upper()), ("codex", session), ("claude", session)])

    def test_attachment_claims_survive_restart_and_reject_stale_updates(self):
        self.populate()
        binary = self.root / "fixture-server"
        shutil.copy(BIN / "rig-core", binary)
        bridge = self.root / "rig-core"
        cli = self.root / "rig"
        nonce = str(uuid.uuid4())

        boot = "aaaaaaaa-1111-2222-3333-444444444444"
        ticket = str(uuid.uuid4())
        binding = dict(database=str(self.db), key=KEY, nonce=nonce, launch_exe=str(BIN / "rig-core"))
        first = dict(terminal="t1", created=1, pid=42, start=boot + ":123", binding=binding)
        daemon = dict(pid=43, start=boot + ":100")
        selector = dict(thread=THREAD, daemon=daemon)

        def encode(value):
            return json.dumps(value, separators=(",", ":"))

        def saved():
            return self.writer.execute("SELECT pin FROM conversations WHERE rig=?", (KEY,)).fetchone()[0]

        with self.db.open("r+b") as db:
            def state(action, **fields):
                request = {action: dict(key=KEY, **fields)}
                return self.submit(dict(op="state", request=request), db.fileno())

            def claim(pin, previous=None):
                return state("Claim", nonce=nonce, previous=previous, session=THREAD, pin=encode(pin))

            def enrich(original, evidence=selector, recovery=None):
                return state("Enrich", nonce=nonce, original=original, selector=evidence,
                             ticket=recovery, wait=dict(secs=0, nanos=0))

            bridge.symlink_to(sys.executable)
            with self.core(binary) as self.pid:
                self.assertTrue(state("Attempt", session=THREAD, nonce=nonce))
                self.assertFalse(state("Claim", nonce=KEY, previous=None, session=THREAD, pin=encode(first)))
                self.assertFalse(state("Claim", nonce=nonce, previous=None, session=KEY, pin=encode(first)))
            bridge.unlink()
            cli.symlink_to(sys.executable)
            with self.core(binary) as self.pid:
                self.assertFalse(claim(first))
                self.assertEqual(self.writer.execute(
                    "SELECT nonce,pin FROM conversations WHERE rig=?", (KEY,)).fetchone(), (nonce, None))
            cli.unlink()
            bridge.symlink_to(sys.executable)
            with self.core(binary) as self.pid:
                self.assertTrue(claim(first))
            with self.core(binary) as self.pid:
                self.assertFalse(claim(dict(first, pid=44)))
                self.assertFalse(state("Release", nonce=nonce, pin=None))
                original = encode(first)
                for change in [dict(terminal="t2"), dict(created=2), dict(pid=44), dict(start=boot + ":124"),
                               dict(binding=dict(binding, database="/other"))]:
                    self.assertFalse(enrich(encode(dict(first, **change))))
                self.assertFalse(enrich(original, dict(selector, thread=KEY)))
            with self.core(binary) as self.pid:
                self.assertEqual(saved(), original)
                self.assertTrue(enrich(original, selector, ticket))
                previous = saved()
                self.assertEqual(json.loads(previous), dict(first, selector=selector, ticket=ticket))
                projection = self.submit("Sidebar", db.fileno(), route="read")
                row, = json.loads(projection)["result"]["Ok"]["Sidebar"]
                self.assertEqual(row["pin"], dict(first, selector=selector))
                self.assertNotIn(ticket.encode(), projection)
                self.assertEqual(saved(), previous)
                self.assertFalse(enrich(original))
                self.assertFalse(state("Release", nonce=nonce, pin=original))
            for ticks in [124, 125]:
                with self.core(binary) as self.pid:
                    restored = dict(first, restored=True, binding=dict(binding, launch_exe=None),
                                    start=f"{boot}:{ticks}")
                    for change in [dict(terminal="t2"), dict(created=2)]:
                        self.assertFalse(claim(restored, encode(dict(json.loads(previous), **change))))
                    self.assertEqual(saved(), previous)
                    self.assertTrue(claim(restored, previous))
                    self.assertFalse(claim(restored, previous))
                    self.assertFalse(enrich(original, selector, ticket))
                    self.assertFalse(state("Release", nonce=nonce, pin=previous))
                    original = encode(restored)
                    ticket = str(uuid.uuid4()) if ticks == 124 else None
                    self.assertTrue(enrich(original, selector, ticket))
                    previous = saved()
                    self.assertEqual(json.loads(previous), dict(restored, selector=selector,
                                     **({"ticket": ticket} if ticket else {})))
            with self.core(binary) as self.pid:
                self.assertNotIn("ticket", json.loads(previous))
                self.assertEqual(saved(), previous)
                self.assertTrue(state("Release", nonce=nonce, pin=previous))
                self.assertIsNone(saved())

    def test_page_handoff_and_large_notes(self):
        with contextlib.ExitStack() as stack:
            fd = os.open(self.root, os.O_DIRECTORY)
            stack.callback(os.close, fd)
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.assertEqual(self.page("create", token="locked"),
                             dict(id=1, error=True, outcome="notDispatched"))
        with self.core() as self.pid:
            body = "λ" * 600000
            self.assertEqual(self.page("save", page=dict(id=1, revision=1, title="Big", body=body))["value"]["revision"], 2)
            self.assertEqual(self.page("snapshot")["value"]["tree"]["pages"][0]["body"], body)
            self.assertEqual(self.page("create", token="nested", parent=1)["value"]["id"], 3)
        self.assertEqual(self.page("list")["value"]["tree"]["pages"][1]["parent"], 1)

    def test_same_user_needs_read_proof(self):
        expected = self.populate()
        with self.core() as self.pid, self.db.open("rb") as file:
            self.assertEqual(self.listing(), expected)
            self.db.chmod(0)
            try:
                self.assertEqual(self.listing(1), {"error": "Cannot open profile", "outcome": "notDispatched"})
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
                        request(conversation_list_v1=dict(self.profile, database=[0, 0]))]:
                with self.connect(bad) as peer:
                    self.assertEqual(peer.recv(1), b"")
            self.assertEqual(self.listing(), expected)

    def test_disappearing_impostor_cannot_redirect_a_save(self):
        with socket.socket(socket.AF_UNIX) as server:
            server.settimeout(5)
            server.bind(self.address)
            server.listen()
            with subprocess.Popen([BIN / "rig-core", "bridge", self.db], env=self.env,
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
                        received = receive(peer)
                        self.assertEqual(received, dict(self.request, id=received["id"]))
                        self.assertEqual(uuid.UUID(received["id"]).version, 4)
                        if greeting:
                            peer.sendall(frame(greeting))
                            self.assertEqual(peer.recvmsg(1, 128)[:2], (b"", []))
                        else:
                            fcntl.flock(fd, fcntl.LOCK_UN)
                    output, _ = child.communicate(timeout=6)
                    self.assertEqual(child.returncode, 1)
                    self.assertEqual(set(json.loads(output)), {"error", "outcome"})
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
                inspect = subprocess.run([BIN / "rig", "wake", "inspect", KEY, "--client-id", THREAD,
                                          *self.args], env=self.env, capture_output=True, timeout=1)
                self.assertEqual(inspect.returncode, 1)
                self.assertEqual(json.loads(inspect.stdout), {"error": "Unknown wait", "outcome": "notDispatched"})
                self.assertEqual(self.listing()["conversations"][0]["title"], "changed")
            for text in ["x" * (1024**2 + 1), "\n" * (512 * 1024)]:
                title(text)
                self.listing(1)


if __name__ == "__main__":
    unittest.main()
