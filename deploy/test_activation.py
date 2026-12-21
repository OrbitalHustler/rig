"""Run installed commands in a disposable home with real Linux peers and SQLite."""

import fcntl
import json
import os
import runpy
import select
import shutil
import signal
import socket
import sqlite3
import subprocess
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import test_launcher


# Replace only the expensive build. Keep selection, process control and storage.
SWITCH = """
import json, os, runpy, sys
from pathlib import Path
tool, name = sys.argv[1:]
g = runpy.run_path(tool)["deploy"].__globals__
g["stage"] = lambda activate: name
g["STARTUP"] = 1
g["DRAIN"] = 1
if name in ("unconfirmed", "pending-sync", "rollback-sync"):
    sync = os.fsync
    def fail_sync(fd):
        path = Path(os.readlink(f"/proc/self/fd/{fd}"))
        if path == g["ROOT"]:
            pending = g["selection"]().pending
            if (pending and name == "pending-sync") or (not pending and name == "rollback-sync"):
                raise OSError("selection directory sync failed")
        elif name == "unconfirmed" and not json.loads(path.read_bytes())["pending"]:
            raise OSError("confirmation failed")
        return sync(fd)
    os.fsync = fail_sync
if name == "interrupt":
    g["spawn_editor"] = lambda *a, **kw: os._exit(44)
g["deploy"](["rollback"] if name in ("interrupt", "rollback-sync") else [])
"""

PEER = r'''#!/usr/bin/python3 -I
import json, os, socket, sqlite3, subprocess, sys, uuid, time
from pathlib import Path

p = Path(os.environ["RIG_PROFILE_DIR"])
tree = Path(sys.argv[1]).parent.parent
mode = (tree / "mode").read_text()
if mode == "gated":
    (p / "paused").write_text(str(os.getpid()))
    while not (p / "resume").exists():
        time.sleep(.01)
    sys.exit(3)
os.close(int(os.environ.pop("RIG_STARTUP_FD")))
if (p / ".control/desktop.sock").exists():
    with socket.socket(socket.AF_UNIX) as incumbent:
        try:
            incumbent.connect(str(p / ".control/desktop.sock"))
        except ConnectionRefusedError:
            pass
        else:
            sys.exit(0)
with (p / "starts").open("a") as log:
    print(tree.name, file=log)
if mode == "peer" and os.fork():
    os.wait()
    sys.exit()
database = p / "pages.sqlite"
if mode in ("before-bridge", "empty-bridge", "partial-bridge"):
    (p / ".control").mkdir(mode=0o700)
    if mode != "before-bridge":
        import resource, signal
        limit = 4096 if mode == "partial-bridge" else 0
        resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))
        signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
        os.execv(os.environ["TEST_CORE"], [os.environ["TEST_CORE"], "bridge", database])
    sys.exit(3)
subprocess.run([os.environ["TEST_CORE"], "bridge", database], stdin=subprocess.DEVNULL, check=True)
db = sqlite3.connect(database)
db.execute("PRAGMA journal_mode=WAL")
if mode == "exit":
    sys.exit(3)
folder = p / ".control"
folder.mkdir(mode=0o700, exist_ok=True)
os.chdir(folder)
server = socket.socket(socket.AF_UNIX)
Path("desktop.sock").unlink(missing_ok=True)
server.bind("desktop.sock")
server.listen()
server.settimeout(10)
instance = str(uuid.uuid4())
first = True
while True:
    conn, _ = server.accept()
    with conn:
        data = conn.makefile("rb").read()
        if not data:
            continue
        req = json.loads(data)
        if req["profile"] != str(p) or req["release"] != str(tree):
            continue
        status = "healthy"
        if req["op"] == "close":
            assert req["instance"] == instance
            with (p / "closes").open("a") as log:
                print(tree.name, file=log)
            if (p / "veto").exists():
                status = "veto"
            else:
                db.execute("INSERT INTO pages(id,token,title,body) VALUES (42,'test','Title','Dirty Ω') "
                           "ON CONFLICT(id) DO UPDATE SET body=excluded.body")
                db.commit()
                status = "drained"
        elif not (p / "allow").exists() and (
                (first and mode in ("slow", "nonce")) or mode == "silent" or (p / "silent").exists()):
            first = False
            with (p / "expired").open("a") as log:
                print(req["nonce"], file=log)
            continue
        elif (mode == "timeout" and not (p / "allow").exists()) or first:
            status = "unavailable"
        if (p / "allow").exists():
            status = "healthy" if req["op"] == "probe" else status
        first = False
        if mode == "crash":
            conn.close()
            time.sleep(0.25)  # Socket loss precedes process exit.
            break
        reply = dict(req, instance=instance, pid=os.getpid(), status=status)
        if mode in ("profile", "release", "nonce", "pid") and not (p / "allow").exists():
            reply[mode] = 1 if mode == "pid" else "wrong"
            reply["status"] = "healthy"
        if not (req["op"] == "close" and (p / "drop-close").exists()):
            conn.sendall(json.dumps(reply).encode())
    if status == "drained" and not (p / "linger").exists():
        break
'''


class Activation(unittest.TestCase):
    def setUp(self):
        self.fixture = f = test_launcher.Launcher()
        f.setUp()
        self.addCleanup(f.doCleanups)
        f.call(f.installer)
        self.manage = f.manage
        self.profile = f.home / "data/rig"
        del f.env["RIG_PROFILE_DIR"]
        core = Path(__file__).resolve().parents[1] / "target/debug/rig-core"
        self.assertTrue(core.is_file(), "Run cargo build --frozen first")
        f.env["TEST_CORE"] = str(core)
        self.tool = f.bin / "rig-deploy"
        self.record = f.root / "active"
        self.dispatcher = runpy.run_path(str(self.tool))
        manager = f.home / "manager"
        manager.mkdir()
        for tool in ("systemctl", "systemd-run"):
            shutil.copy(Path(__file__).with_name("fixture-manager.py"), manager / tool)
        f.env["PATH"] = f"{manager}:/usr/bin"
        f.env["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=/nonexistent"
        isolated = patch.dict(os.environ, f.env, clear=True)
        isolated.start()
        self.addCleanup(isolated.stop)
        self.addCleanup(self.stop)

    def drain(self):
        with self.dispatcher["startup_lock"]() as lock:
            self.dispatcher["drain_core"](self.profile, lock)

    def stop(self):
        (self.profile / "linger").unlink(missing_ok=True)
        (self.profile / "veto").unlink(missing_ok=True)
        if self.profile.is_dir():
            (self.profile / "allow").touch()
        if self.record.exists():
            state = json.loads(self.record.read_bytes())
            name = state["pending"] or state["active"]
            self.dispatcher["close_desktop"](self.profile, name)
            self.drain()

    def owner(self, tree):
        result = self.fixture.call(tree / "target/debug/rig", "core", "status", "--profile",
                                   self.profile)
        pid = json.loads(result)["pid"]
        self.assertEqual(Path(os.readlink(f"/proc/{pid}/exe")), tree / "target/debug/rig-core")
        return pid

    def prepare(self, name, mode):
        tree = self.fixture.build(name)
        for binary in ("rig", "rig-core"):
            shutil.copy(Path(self.fixture.env["TEST_CORE"]).with_name(binary),
                        tree / "target/debug" / binary)
        if mode == "broken-core":
            (tree / "target/debug/rig-core").write_text("#!/bin/sh\nexit 3\n")
        self.write_sidebar(tree / "desktop/sidebar", name)
        (tree / "schema").write_text("6\n")
        (tree / "mode").write_text(mode)
        (tree / "node_modules/electron/dist/electron").write_text(PEER)
        return tree

    def install(self, name, mode="ok", code=0):
        tree = self.prepare(name, mode)
        self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool, name, code=code)
        return tree

    def adopt_sidebar(self):
        f = self.fixture
        f.env["PATH"] = f"{f.bin}:" + f.env["PATH"]
        checker = f.bin / "herdr-app"
        checker.write_text("""#!/bin/sh
set -eu
test "$1" = check
test "$2" != "$HOME/.config/herdr-app/mods/rig-side"
touch "$2/gpui-kit.d.ts" "$2/jsconfig.json"
value=$(cat "$2/main.js")
touch "$HOME/checked-$value"
while test -e "$HOME/hold-$value"; do sleep 0.01; done
test "$value" != invalid
""")
        checker.chmod(0o755)
        self.clone = f.home / ".config/herdr-app/mods/rig-side"
        self.write_sidebar(self.clone, "original")
        (self.clone / ".rig-managed").touch()
        (self.clone / "source.js").touch()
        return self.clone / "main.js"

    def write_sidebar(self, path, value):
        path.mkdir(parents=True)
        for item in ("main.js", "spaces.js", "agents.js", "menus.js", "sidebar.js",
                     "rig.js", "rig.svg", "associations.js"):
            (path / item).write_text(value)
        (path / "mod.json").write_text("{}")

    def test_sidebar_activation(self):
        main = self.adopt_sidebar()
        a = self.install("A")
        self.assertEqual(main.read_text(), "A")
        self.assertEqual((self.clone / "source.js").read_text(),
                         f'export const source = {{"binary": "{self.fixture.bin}/rig"}};\n')
        self.install("invalid", code=1)
        self.assertFalse((self.profile / "closes").exists())
        self.install("B")
        self.assertEqual(main.read_text(), "B")
        main.write_text("preview")
        (a / "mode").write_text("exit")
        self.manage("rollback", code=1)
        self.assertEqual(main.read_text(), "preview")
        (a / "mode").write_text("ok")
        self.manage("rollback")
        self.assertEqual(main.read_text(), "A")
        self.install("unconfirmed", code=1)
        self.assertEqual(main.read_text(), "A")
        self.assertIn("Pending: unconfirmed", self.manage("status", code=1))
        self.stop()
        self.manage("rollback")
        self.assertEqual(main.read_text(), "A")

    def test_sidebar_adoption(self):
        main = self.adopt_sidebar()
        marker = self.clone / ".rig-managed"
        marker.unlink()
        self.install("unmarked", code=1)
        marker.touch()
        extra = self.clone / "notes"
        extra.write_text("mine")
        self.install("extra", code=1)
        self.assertEqual(extra.read_text(), "mine")
        extra.unlink()
        sentinel = self.clone.parent / "other"
        sentinel.write_text("other")
        (self.clone / "jsconfig.json").symlink_to(sentinel)
        self.install("linked", code=1)
        self.assertEqual(sentinel.read_text(), "other")
        self.assertEqual(main.read_text(), "original")
        self.assertFalse(self.record.exists())

    def test_sidebar_dev(self):
        main = self.adopt_sidebar()
        self.install("A")
        f = self.fixture
        source = f.checkout / "desktop/sidebar"
        self.write_sidebar(source, "initial")
        hold = f.home / "hold-slow"
        hold.touch()

        def save(value):
            temp = source / "temp"
            temp.write_text(value)
            temp.replace(source / "main.js")

        def until(check):
            deadline = time.monotonic() + 4
            while not check():
                self.assertIsNone(watcher.poll())
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.01)

        log = f.home / "watcher.log"
        with log.open("wb") as out, subprocess.Popen(
            # A background test shell can pass SIG_IGN through exec.
            ["env", "--default-signal=INT", self.tool, "dev", "herdr"],
            cwd=f.checkout, env=f.env,
            stdout=out, stderr=subprocess.STDOUT,
        ) as watcher:
            try:
                until(lambda: main.read_text() == "initial")
                save("slow")
                until((f.home / "checked-slow").exists)
                self.manage("restore", "A", code=1)
                save("invalid")
                hold.unlink()
                until((f.home / "checked-invalid").exists)
                save("fixed")
                until((f.home / "checked-fixed").exists)
                until(lambda: log.read_bytes().count(b"Published ") >= 2)
            finally:
                watcher.send_signal(signal.SIGINT)
                try:
                    watcher.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    watcher.kill()
                    raise
        output = log.read_bytes()
        self.assertEqual(watcher.returncode, 0, output)
        self.assertEqual(output.count(b"Published "), 2, output)
        self.assertIn(b"Sidebar update failed", output)
        self.install("failed", "exit", code=1)
        self.assertEqual(main.read_text(), "fixed")
        self.assertIn("Active: A", self.manage("status"))

    def test_upgrade_and_rollback(self):
        a = self.install("A")
        database = self.profile / "pages.sqlite"
        with closing(sqlite3.connect(database)) as db, db:
            db.executescript("""
                INSERT INTO pages(id, token, body) VALUES (42, 'test', 'Original');
                INSERT INTO conversations(number,rig,page,cwd,account,root,session)
                    VALUES (7,'rig-id',42,'/work','test','/root','saved-session');
                CREATE TABLE extension(value TEXT);
                INSERT INTO extension VALUES ('unchanged');
            """)

        def preserved(path):
            with closing(sqlite3.connect(path)) as db, db:
                self.assertEqual(db.execute("SELECT number,rig,session FROM conversations").fetchall(),
                                 [(7, "rig-id", "saved-session")])
                self.assertEqual(db.execute("SELECT id,body FROM pages").fetchall(), [(42, "Dirty Ω")])
                self.assertEqual(db.execute("SELECT * FROM extension").fetchall(), [("unchanged",)])

        (self.profile / "veto").touch()
        self.install("veto", code=1)
        self.assertIn("Active: A", self.manage("status"))
        (self.profile / "veto").unlink()
        self.fixture.env["RIG_PROFILE_DIR"] = str(self.profile)
        b = self.install("B")
        self.assertIn("Previous: A", self.manage("status"))
        backup, = self.fixture.root.glob("backup-*.sqlite")
        preserved(backup)
        preserved(database)
        self.stop()
        (b / "target/debug/rig").unlink()
        self.assertIn("Previous: A", self.manage("status", code=1))
        self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool, "interrupt", code=44)
        self.assertIn("Pending: A rollback", self.manage("status", code=1))
        self.fixture.call(self.fixture.bin / "Rig", code=1)
        self.manage("rollback")
        self.assertIn("Active: A", self.manage("status"))
        self.assertTrue(a.exists())
        preserved(database)

    def test_selection_sync_failure(self):
        self.install("pending-sync", code=1)
        self.assertFalse((self.profile / "starts").exists())
        self.assertIn("Pending: pending-sync", self.manage("status", code=1))
        result = self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool,
                                   "rollback-sync", code=1)
        self.assertIn("Starting rollback", result)
        self.assertNotIn("Confirmed:", result)
        self.assertEqual((self.profile / "starts").read_text().split(), ["pending-sync"])

    def test_core_handoff(self):
        a = self.install("A")
        pid = self.owner(a)
        (self.profile / "veto").touch()
        self.install("veto", code=1)
        self.assertEqual(self.owner(a), pid)
        (self.profile / "veto").unlink()
        self.dispatcher["close_desktop"](self.profile, "A")
        self.assertEqual(self.owner(a), pid)
        b = self.install("B")
        self.assertFalse(Path(f"/proc/{pid}").exists())
        replacement = self.owner(b)
        self.manage("rollback")
        self.assertFalse(Path(f"/proc/{replacement}").exists())
        self.owner(a)

    def test_unverified_lock(self):
        a = self.install("A")
        self.stop()
        fd = os.open(self.profile, os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.install("B", code=1)
            self.assertIn("Active: A", self.manage("status"))
            self.assertEqual((self.profile / "starts").read_text().split(), ["A"])
        finally:
            os.close(fd)
        self.install("C")
        self.manage("rollback")
        self.owner(a)

    def retry_first_launch(self, mode):
        tree = self.install("A", mode, code=1)
        self.assertIn("Pending: A", self.manage("status", code=1))
        path = self.profile / "pages.sqlite"
        if mode == "before-bridge":
            self.assertFalse(path.exists())
        elif mode == "partial-bridge":
            self.assertEqual(path.stat().st_size, 4096)
            self.assertTrue((self.profile / "pages.sqlite-journal").is_file())
        else:
            self.assertEqual(path.stat().st_size, 0)
        (tree / "mode").write_text("ok")
        self.manage("rollback")
        self.owner(tree)
        self.assertFalse(list(self.fixture.root.glob("backup-*.sqlite")))

    def test_pending_before_bridge(self):
        self.retry_first_launch("before-bridge")

    def test_pending_empty_bridge(self):
        self.retry_first_launch("empty-bridge")

    def test_pending_partial_bridge(self):
        self.retry_first_launch("partial-bridge")

    def test_pending_growth_refuses_unsupported_layout(self):
        self.interrupt_growth(unsupported=True, pending=True)
        result = subprocess.run([self.tool, "rollback"], env=self.fixture.env,
                                capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Unsupported schema 6 layout for pages", result.stderr)
        self.assertEqual((self.profile / "starts").read_text().split(), ["unconfirmed"])

    def test_pending_desktop_lock_without_control(self):
        tree = self.install("unconfirmed", code=1)
        self.stop()
        lock = self.profile / "SingletonLock"
        with subprocess.Popen(["/usr/bin/cat"], stdin=subprocess.PIPE, env=self.fixture.env) as peer:
            target = f"{socket.gethostname()}-{peer.pid}"
            lock.symlink_to(target)
            self.manage("rollback", code=1)
            self.assertIsNone(peer.poll())
            self.assertEqual((self.profile / "starts").read_text().split(), ["unconfirmed"])
            peer.kill()
        self.manage("rollback")
        self.owner(tree)
        self.assertEqual(os.readlink(lock), target)

    def test_pending_growth(self):
        tree, committed = self.interrupt_growth(pending=True)
        self.manage("rollback")
        self.owner(tree)
        backup, = self.fixture.root.glob("backup-*.sqlite")
        for path in (backup, self.profile / "pages.sqlite"):
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                self.assertEqual(db.execute("SELECT * FROM pages").fetchall(), committed)

    def interrupt_growth(self, *, unsupported=False, pending=False):
        tree = self.install("unconfirmed", code=1) if pending else self.install("A")
        self.stop()
        path = self.profile / "pages.sqlite"
        with closing(sqlite3.connect(path)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=DELETE").fetchone(), ("delete",))
            if unsupported:
                db.execute("ALTER TABLE pages ADD COLUMN extra TEXT")
            committed = db.execute("SELECT * FROM pages").fetchall()
            pages, = db.execute("PRAGMA page_count").fetchone()

        # Stop only the real writer on its first append, after page 1 changed.
        size = path.stat().st_size
        save = dict(id=1, op="save", page=dict(id=42, title="Growing", body="x" * 131072))
        result = subprocess.run(["/usr/bin/python3", "-I", "-c", """
import os, resource, signal, sys
size = os.stat(sys.argv[2]).st_size
resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
os.execv(sys.argv[1], [sys.argv[1], "bridge", sys.argv[2]])
""", self.fixture.env["TEST_CORE"], path], env=self.fixture.env, cwd=self.fixture.home,
            input=json.dumps(save) + "\n", text=True, timeout=5)
        self.assertEqual(result.returncode, -signal.SIGXFSZ)
        self.assertEqual(path.stat().st_size, size)
        self.assertGreater(int.from_bytes(path.read_bytes()[28:32], "big"), pages)
        return tree, committed

    def assert_hot_refusal(self, message):
        files = [self.profile / name for name in ("pages.sqlite", "pages.sqlite-journal")]
        before = [file.read_bytes() for file in files]
        result = subprocess.run([self.fixture.bin / "Rig"], env=self.fixture.env,
                                capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 1)
        self.assertIn(message, result.stderr)
        self.assertEqual([file.read_bytes() for file in files], before)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A"])

    def test_hot_unsupported_layout(self):
        self.interrupt_growth(unsupported=True)
        self.assert_hot_refusal("Unsupported schema 6 layout for pages")

    def test_managed_open_recovers_interrupted_growth(self):
        tree, committed = self.interrupt_growth()
        self.assert_recovered(tree, committed)

    def test_managed_open_recovers_spilled_save(self):
        tree = self.install("A")
        self.stop()
        path = self.profile / "pages.sqlite"
        journal = self.profile / "pages.sqlite-journal"
        with closing(sqlite3.connect(path)) as db, db:
            self.assertEqual(db.execute("PRAGMA journal_mode=DELETE").fetchone(), ("delete",))
            db.execute("UPDATE pages SET body=? WHERE id=42", ("Ω" * 65536,))
            committed = db.execute("SELECT * FROM pages").fetchall()

        # Force dirty pages onto disk, then exit without committing or closing.
        before = path.read_bytes()
        self.fixture.call("/usr/bin/python3", "-I", "-c", """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("PRAGMA cache_size=5")
db.execute("UPDATE pages SET body=? WHERE id=42", ("x" * 131072,))
os._exit(0)
""", path)
        dirty = path.read_bytes()
        self.assertNotEqual(dirty, before)
        hot = journal.read_bytes()
        launch = self.fixture.bin / "Rig"

        def refused():
            self.fixture.call(launch, code=1)
            self.assertEqual(path.read_bytes(), dirty)
            self.assertEqual(journal.read_bytes(), hot)

        for file in (path, journal):
            file.chmod(0o400)
            refused()
            file.chmod(0o600)
        fd = os.open(self.profile, os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_SH)
            refused()
        finally:
            os.close(fd)
        self.assert_recovered(tree, committed)

    def assert_recovered(self, tree, committed):
        path = self.profile / "pages.sqlite"
        launch = self.fixture.bin / "Rig"
        with subprocess.Popen([launch], env=self.fixture.env) as child:
            try:
                deadline = time.monotonic() + 6
                while not self.dispatcher["core_pid"](tree, self.profile):
                    self.assertIsNone(child.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.02)
                # A second open waits for admission before we close the first window.
                self.fixture.call(launch)
                self.owner(tree)
                self.assertEqual((self.profile / "starts").read_text().split(), ["A", "A"])
                with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                    self.assertEqual(db.execute("SELECT * FROM pages").fetchall(), committed)
                    self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
            finally:
                self.stop()
            self.assertEqual(child.wait(timeout=5), 0)

    def test_open_with_offline_lock(self):
        a = self.install("A")
        self.drain()
        launch = self.fixture.bin / "Rig"
        fd = os.open(self.profile, os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.fixture.call(launch, code=1)
            self.assertIsNone(self.dispatcher["core_pid"](a, self.profile))
            # A shared operation after desktop health must reach the real
            # admission attempt even if it spans the entire launcher check.
            fcntl.flock(fd, fcntl.LOCK_SH)
            core = a / "target/debug/rig-core"
            core.rename(core.with_suffix(".real"))
            core.write_text("""#!/bin/sh
mv "$0.real" "$0"
touch "$HOME/entered"
exec "$0" "$@"
""")
            core.chmod(0o700)
            with subprocess.Popen([launch], env=self.fixture.env) as child:
                deadline = time.monotonic() + 3
                while not (self.fixture.home / "entered").exists():
                    self.assertIsNone(child.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.01)
                fcntl.flock(fd, fcntl.LOCK_UN)
                self.assertEqual(child.wait(timeout=5), 0)
        finally:
            os.close(fd)
        self.owner(a)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A"])

    def test_expired_probe_and_lost_close(self):
        a = self.install("A", "slow")
        self.owner(a)
        expired = self.profile / "expired"
        self.assertEqual(len(expired.read_text().split()), 1)
        self.drain()
        silent = self.profile / "silent"
        silent.touch()
        # Bound both incumbent discovery and follow-up probes by one deadline.
        launcher = a / "launcher"
        launcher.write_text(launcher.read_text().replace("STARTUP = 15", "STARTUP = 0.5"))
        launch = self.dispatcher["open_desktop"]
        with patch.dict(os.environ, self.fixture.env, clear=True):
            with self.assertRaises(TimeoutError):
                launch([])
        nonces = expired.read_text().split()
        self.assertGreater(len(nonces), 2)
        self.assertEqual(len(nonces), len(set(nonces)))
        self.assertIsNone(self.dispatcher["core_pid"](a, self.profile))
        self.assertEqual((self.profile / "starts").read_text().split(), ["A"])
        silent.unlink()
        # Leave the peer reachable so a replay would be counted too.
        (self.profile / "linger").touch()
        drop = self.profile / "drop-close"
        drop.touch()
        try:
            with self.assertRaises((ValueError, SystemExit)):
                self.dispatcher["close_desktop"](self.profile, "A")
        finally:
            drop.unlink()
        self.assertEqual((self.profile / "closes").read_text().split(), ["A"])

    def test_silent_new_window(self):
        a = self.install("A", "silent", code=1)
        self.assertGreater(len((self.profile / "expired").read_text().split()), 1)
        self.assertIsNone(self.dispatcher["core_pid"](a, self.profile))

    def test_core_failure_preserves_window(self):
        self.install("A")
        b = self.install("B", "broken-core", code=1)
        self.assertIn("Active: B", self.manage("status"))
        self.assertEqual((self.fixture.home / "attempts").read_text().split(), ["started"] * 4)
        rows = [json.loads(line) for line in (self.profile / "logs/core.log").read_text().splitlines()]
        self.assertEqual([row["event"] for row in rows], ["start", "ready", "stop"] + ["failed"] * 3)
        self.assertEqual(len({row["run"] for row in rows}), 4)
        for path in (self.profile / "logs").iterdir():
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.fixture.call(self.fixture.bin / "rig", "core", "status", "--profile",
                          self.profile, code=1)
        shutil.copy(Path(self.fixture.env["TEST_CORE"]).with_name("rig-core"),
                    b / "target/debug/rig-core")
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(b)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A", "B"])
        self.assertEqual((self.profile / "closes").read_text().split(), ["A"])

    def test_interrupted_candidate_excludes_rollback(self):
        a = self.install("A")
        self.prepare("B", "gated")
        paused = self.profile / "paused"
        with subprocess.Popen(["/usr/bin/python3", "-I", "-c", SWITCH, self.tool, "B"],
                              env=self.fixture.env) as launch:
            try:
                deadline = time.monotonic() + 6
                while not paused.exists() or not paused.read_text():
                    self.assertIsNone(launch.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.02)
                child = os.pidfd_open(int(paused.read_text()))
                self.addCleanup(os.close, child)
                launch.kill()
                launch.wait(timeout=3)
                self.manage("rollback", code=1)
                self.assertEqual(json.loads(self.record.read_text())["pending"], "B")
                self.assertEqual((self.profile / "starts").read_text().split(), ["A"])
            finally:
                (self.profile / "resume").touch()
            self.assertTrue(select.select([child], [], [], 3)[0])
        self.manage("rollback")
        self.owner(a)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A", "A"])

    def test_late_manager_stop_excludes_next_activation(self):
        self.install("A")
        self.prepare("B", "ok")
        home = self.fixture.home
        tool = home / "manager/systemctl"
        # Hold the real child call immediately before the fixture handles Stop.
        tool.write_text(tool.read_text().replace("    stop.touch()", """
    (home / "late").write_text(str(os.getpid()))
    while not (home / "resume-stop").exists():
        time.sleep(.01)
    stop.touch()"""))
        with subprocess.Popen(["/usr/bin/python3", "-I", "-c", SWITCH, self.tool, "B"],
                              env=self.fixture.env) as deploy:
            deadline = time.monotonic() + 5
            try:
                late = home / "late"
                while not late.exists() or not late.read_text():
                    self.assertIsNone(deploy.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.02)
                child = os.pidfd_open(int(late.read_text()))
                self.addCleanup(os.close, child)
                deploy.kill()
                deploy.wait(timeout=3)
                with self.assertRaises(BlockingIOError):
                    with self.dispatcher["startup_lock"]():
                        self.fail("A late stop can target a new owner")
            finally:
                (home / "resume-stop").touch()
            self.assertTrue(select.select([child], [], [], 5)[0])

    def test_open_after_stop_was_queued(self):
        a = self.install("A")
        old = self.owner(a)
        self.dispatcher["close_desktop"](self.profile, "A")
        # StopUnit accepted, both callers gone, but systemd has yet to run the job.
        home = self.fixture.home
        tool = home / "manager/systemctl"
        tool.write_text(tool.read_text().replace("    for key, value in fields.items():", """
    if fields["MainPID"] == """ + str(old) + """:
        (home / "saw-job").touch()
        if "Job" in args[2]: fields["Job"] = "391"
    for key, value in fields.items():"""))
        with subprocess.Popen([self.fixture.bin / "Rig"], env=self.fixture.env) as opened:
            try:
                deadline = time.monotonic() + 5
                while not (home / "saw-job").exists():
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.02)
                self.assertEqual(self.owner(a), old)
                with self.assertRaises(subprocess.TimeoutExpired):
                    opened.wait(timeout=.5)
            finally:
                (home / "stop-service").touch()
            self.assertEqual(opened.wait(timeout=6), 0)
        self.assertNotEqual(self.owner(a), old)

    def test_fresh_open_during_retired_retry(self):
        a = self.install("A")
        self.dispatcher["close_desktop"](self.profile, "A")
        # The old session died in its final drain, after Quit was committed.
        (self.profile / ".core-quit").write_text("5519bedd-6c97-4d38-a02e-f1c2d0c19f33")
        os.kill(self.owner(a), signal.SIGKILL)
        service = self.fixture.home / "service.json"
        deadline = time.monotonic() + 3
        while json.loads(service.read_text())["ActiveState"] != "activating":
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.02)
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(a)

    def test_switch_cancels_backoff(self):
        a = self.install("A")
        pid = self.owner(a)
        os.kill(pid, signal.SIGKILL)
        service = self.fixture.home / "service.json"
        deadline = time.monotonic() + 3
        while json.loads(service.read_text())["ActiveState"] != "activating":
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.02)
        b = self.install("B")
        self.owner(b)
        self.assertEqual((self.fixture.home / "attempts").read_text().split(), ["started"] * 2)
        rows = [json.loads(line) for line in (self.profile / "logs/core.log").read_text().splitlines()]
        self.assertEqual([row["event"] for row in rows], ["start", "ready", "failed", "start", "ready"])
        self.assertEqual(rows[0]["run"], rows[2]["run"])
        self.assertNotEqual(rows[0]["run"], rows[3]["run"])

    def test_failed_rollback(self):
        a = self.install("A")
        b = self.install("B")
        (a / "mode").write_text("exit")
        self.manage("rollback", code=1)
        self.assertIn("Active: B", self.manage("status"))
        (b / "mode").write_text("exit")
        self.manage("rollback", code=1)
        self.assertIn("Pending: B recovery", self.manage("status", code=1))
        self.assertEqual((self.profile / "starts").read_text().split(), list("ABABAB"))

    def test_broken_candidate(self):
        self.install("A")
        self.install("bad", "exit", code=1)
        self.assertIn("Active: A", self.manage("status"))
        self.assertEqual((self.profile / "starts").read_text().split(), ["A", "bad", "A"])

    def test_wrong_response(self):
        for mode in ("nonce", "release", "pid", "profile", "peer"):
            with self.subTest(mode=mode):
                self.install(mode, mode, code=1)
                self.assertIn("Pending: " + mode, self.manage("status", code=1))
                self.stop()
                self.record.unlink()
                (self.profile / "allow").unlink()

    def test_missing_fallback(self):
        self.install("A")
        b = self.install("B")
        self.stop()
        (b / "target/debug/rig").unlink()
        self.install("C", "crash", code=1)
        self.assertIn("Active: A", self.manage("status"))
        self.assertEqual((self.profile / "starts").read_text().split(), list("ABCA"))

    def test_interrupted_upgrade_with_missing_active(self):
        self.install("A")
        b = self.install("B")
        self.stop()
        (b / "target/debug/rig").unlink()
        state = json.loads(self.record.read_bytes())
        state.update(operation="upgrade", pending="C")
        self.record.write_text(json.dumps(state) + "\n")
        self.manage("rollback")
        self.assertIn("Active: A", self.manage("status"))
        self.assertEqual((self.profile / "starts").read_text().split(), list("ABA"))

    def test_incompatible_layout_before_close(self):
        self.install("A")
        self.install("B")
        original = self.record.read_bytes()
        backups = set(self.fixture.root.glob("backup-*.sqlite"))
        changes = [
            ("ALTER TABLE pages ADD COLUMN required TEXT NOT NULL",
             "ALTER TABLE pages DROP COLUMN required"),
            ("ALTER TABLE conversations ADD COLUMN required TEXT NOT NULL",
             "ALTER TABLE conversations DROP COLUMN required"),
            ("ALTER TABLE workspace ADD COLUMN extra TEXT",
             "ALTER TABLE workspace DROP COLUMN extra"),
            ("ALTER TABLE pages RENAME COLUMN parent_id TO other",
             "ALTER TABLE pages RENAME COLUMN other TO parent_id"),
            ("CREATE UNIQUE INDEX wrong ON pages(title)", "DROP INDEX wrong"),
        ]
        with closing(sqlite3.connect(self.profile / "pages.sqlite")) as db, db:
            db.execute("DELETE FROM pages")
            db.commit()
            for i, (change, undo) in enumerate(changes):
                with self.subTest(change=change):
                    db.execute(change)
                    try:
                        self.manage("rollback", code=1)
                        self.install(f"C{i}", code=1)
                        self.assertEqual(self.record.read_bytes(), original)
                        self.assertEqual(set(self.fixture.root.glob("backup-*.sqlite")), backups)
                        self.assertEqual((self.profile / "closes").read_text().split(), ["A"])
                        self.assertEqual((self.profile / "starts").read_text().split(), ["A", "B"])
                    finally:
                        db.execute(undo)

    def test_no_exit(self):
        self.install("A")
        (self.profile / "linger").touch()
        self.install("B", code=1)
        self.assertIn("Active: A", self.manage("status"))
        self.assertEqual((self.profile / "starts").read_text().split(), ["A"])

    def test_timeout(self):
        self.install("A")
        self.install("late", "timeout", code=1)
        self.assertIn("Pending: late", self.manage("status", code=1))
        self.manage("rollback", code=1)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A", "late"])
        self.stop()
        self.manage("rollback")
        self.assertIn("Active: A", self.manage("status"))

    def test_schema_and_profile(self):
        self.install("A")
        self.stop()
        with closing(sqlite3.connect(self.profile / "pages.sqlite")) as db, db:
            db.execute("PRAGMA user_version=7")
            self.install("B", code=1)
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (7,))
            db.execute("PRAGMA user_version=6")
        alias = self.fixture.home / "alias"
        alias.symlink_to(self.profile)
        for value in (alias, alias / "../rig", self.fixture.home / "other"):
            self.fixture.env["RIG_PROFILE_DIR"] = str(value)
            self.fixture.call(self.fixture.bin / "Rig", code=1)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A"])
        original = self.record.read_bytes()
        self.record.write_bytes(original[:-1])
        self.manage("status", code=1)
        self.record.write_bytes(original)


if __name__ == "__main__":
    unittest.main()
