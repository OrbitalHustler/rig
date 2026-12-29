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
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import test_launcher

schema = runpy.run_path(Path(__file__).resolve().parents[1] / "tests/schema.py")["schema"]


# Replace only the expensive build. Keep selection, process control and storage.
SWITCH = """
import json, os, runpy, sys
from pathlib import Path
tool, name = sys.argv[1:]
g = runpy.run_path(tool)["deploy"].__globals__
g["stage"] = lambda: name
g["STARTUP"] = 1
g["DRAIN"] = 1
if name in ("unconfirmed", "sync-failure"):
    sync = os.fsync
    def fail_sync(fd):
        path = Path(os.readlink(f"/proc/self/fd/{fd}"))
        if name == "sync-failure" and path == g["ROOT"] and g["selection"]().active == name:
            raise OSError("selection directory sync failed")
        if name == "unconfirmed" and path.name.startswith("tmp"):
            raise OSError("confirmation failed")
        return sync(fd)
    os.fsync = fail_sync
if name == "interrupt":
    replace = os.replace
    def interrupt(src, dest):
        replace(src, dest)
        if dest.name == "pages.sqlite":
            os._exit(44)
    os.replace = interrupt
g["deploy"](["rollback"] if name == "interrupt" else [])
"""

PEER = r'''#!/usr/bin/python3 -I
import json, os, socket, sqlite3, subprocess, sys, uuid, time
from pathlib import Path

tree = Path(sys.argv[1]).parent.parent
p = Path(os.environ["RIG_PROFILE_DIR"])
mode = (tree / "mode").read_text()
trial = bool(os.getenv("RIG_INSTALL_TRIAL"))
if mode == "gated" and trial:
    (tree / "paused").write_text(str(os.getpid()))
    while not (tree / "resume").exists():
        time.sleep(.01)
    sys.exit(3)
if "RIG_STARTUP_FD" in os.environ:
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
with (p / "app-checks").open("a") as log:
    print(os.environ.get("RIG_APP_HEALTH_CHECK", "normal"), file=log)
if mode == "peer" and os.fork():
    os.wait()
    sys.exit()
database = p / "pages.sqlite"
if trial:
    args = ["read", "42"] if mode == "review" else ["tree"]
    reply = subprocess.check_output([tree / "target/debug/rig", "page", *args, "--profile", p])
    assert json.loads(reply)
    if mode == "review":
        assert "Dirty Ω" in reply.decode()
        with sqlite3.connect(database) as db:
            assert db.execute("SELECT due FROM summary").fetchone() == (0,)
        assert not (p / "nodes").exists()
        assert not (p / "starts").read_text().split()[1:]
if mode == "exit":
    sys.exit(3)
if mode == "early-close" and not trial:
    sys.exit(0)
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
                db = sqlite3.connect(database)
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
        # Decide while the client is still waiting for EOF. Cleanup can
        # remove the marker as soon as the dropped reply is observed.
        exit_after_reply = status == "drained" and not (p / "linger").exists()
        if not (req["op"] == "close" and (p / "drop-close").exists()):
            conn.sendall(json.dumps(reply).encode())
    if exit_after_reply:
        if trial and mode == "bad-shutdown":
            sys.exit(3)
        break
'''


# Kill only the disposable installer at real handoff boundaries. The next
# ordinary launch, with no test hooks, must open a consistent release.
INTERRUPT = r"""
import os, runpy, signal, sys
from pathlib import Path
tool, name, point = sys.argv[1:]
g = runpy.run_path(tool)["deploy"].__globals__
g["stage"] = lambda: name
def cut(label):
    if point == label:
        os.kill(os.getpid(), signal.SIGKILL)
def after(key, label):
    old = g[key]
    def wrapped(*args, **kwargs):
        result = old(*args, **kwargs)
        cut(label)
        return result
    g[key] = wrapped
after("close_desktop", "close")
after("drain_core", "drain")
after("backup_profile", "backup")
after("trial", "proof")
replace = os.replace
def publish(src, dest):
    if dest == g["ACTIVE"] and name in Path(src).read_text():
        cut("before selection")
        replace(src, dest)
        cut("after selection")
    else:
        replace(src, dest)
os.replace = publish
after("publish", "synced")
after("open_session", "opened")
g["deploy"]([])
"""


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
        if mode in ("broken-core", "trial-core"):
            allowed = "schema|backup" if mode == "trial-core" else "schema"
            (tree / "target/debug/rig-core").write_text(
                f'#!/bin/sh\ncase "$1" in\n{allowed}) exec "$TEST_CORE" "$@";;\n'
                'serve) echo "$@" > "$0.trial";;\nesac\nexit 3\n')
        self.write_sidebar(tree / "desktop/sidebar", name)
        (tree / "mode").write_text(mode)
        # Only shorten deliberate failures. A normal restart can include
        # the service manager's full two-second retry interval.
        if mode != "ok":
            launcher = tree / "launcher"
            launcher.write_text(launcher.read_text().replace("STARTUP = 15", "STARTUP = 2"))
        (tree / "node_modules/electron/dist/electron").write_text(PEER)
        return tree

    def install(self, name, mode="ok", code=0):
        tree = self.prepare(name, mode)
        self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool, name, code=code)
        return tree

    def interrupt_install(self, name, point):
        tree = self.prepare(name, "ok")
        self.fixture.call("/usr/bin/python3", "-I", "-c", INTERRUPT, self.tool,
                          name, point, code=-signal.SIGKILL)
        return tree

    def test_kill_at_each_step(self):
        current = self.install("A")
        db = self.profile / "pages.sqlite"
        original = db.stat().st_ino
        for point in ("close", "drain", "backup", "proof", "before selection",
                      "after selection", "synced", "opened"):
            with self.subTest(point=point):
                candidate = self.interrupt_install(point.replace(" ", "-"), point)
                if point in ("after selection", "synced", "opened"):
                    current = candidate
                self.fixture.call(self.fixture.bin / "Rig")
                self.assertIn("Active: " + current.name, self.manage("status"))
                self.owner(current)
                self.assertEqual(db.stat().st_ino, original)
                with closing(sqlite3.connect(db)) as connection:
                    self.assertEqual(connection.execute("SELECT body FROM pages WHERE id=42")
                                     .fetchone(), ("Dirty Ω",))

    def test_kill_first_install_after_selection(self):
        first = self.interrupt_install("first", "after selection")
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(first)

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
        self.assertIn("Active: A", self.manage("status"))
        # A kill between the two publications leaves the old sidebar until
        # the next explicit install. Opening the app never rewrites a preview.
        interrupted = self.interrupt_install("C", "after selection")
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(interrupted)
        self.assertEqual(main.read_text(), "A")
        self.install("D")
        self.assertEqual(main.read_text(), "D")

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
                INSERT INTO conversations(number,rig,cwd,account,root,session)
                    VALUES (7,'rig-id','/work','test','/root','saved-session');
                INSERT INTO links(rig,node) VALUES('rig-id',42);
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
        self.manage("rollback")
        self.assertIn("Active: A", self.manage("status"))
        self.assertTrue(a.exists())
        preserved(database)

    def test_selection_sync_failure(self):
        tree = self.install("sync-failure", code=1)
        self.assertFalse((self.profile / "starts").exists())
        self.assertIn("Active: sync-failure", self.manage("status"))
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(tree)

    def test_interrupted_bootstrap_and_missing_live_database(self):
        self.profile.mkdir(parents=True)
        marker = self.profile / "keep"
        marker.write_text("keep")
        self.install("bad", "exit", code=1)
        self.assertFalse(self.record.exists())
        self.assertFalse((self.profile / "pages.sqlite").exists())
        a = self.install("A")
        self.owner(a)
        self.stop()
        self.assertEqual(marker.read_text(), "keep")
        # Offline with no live clients, open an incomplete profile.
        db = self.profile / "pages.sqlite"
        db.rename(self.profile / "saved.sqlite")
        with self.assertRaisesRegex(SystemExit, "Missing database"):
            self.dispatcher["open_desktop"]([])
        self.assertFalse(db.exists())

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

    def test_only_selected_session_reviews_after_the_final_save(self):
        self.install("A")
        self.stop()
        (self.profile / "nodes").mkdir()
        with closing(sqlite3.connect(self.profile / "pages.sqlite")) as db:
            db.executescript("""
                INSERT INTO conversations(rig,cwd,account,root,session,provider)
                    VALUES('task','nodes/42','Local','/fixture','thread','codex');
                UPDATE reader SET enabled=1;
                INSERT INTO see(rig,turn,phase) VALUES('task','1','{}');
                INSERT INTO summary(rig,thread,turn,phase,generation,due)
                    VALUES('task','thread','1','{}',0,0);
            """)

        # The private fixture has no Codex. Only a real attempt to read the
        # summary source defers the pending job to a later time.
        def due():
            with closing(sqlite3.connect(self.profile / "pages.sqlite")) as db:
                return db.execute("SELECT due FROM summary").fetchone()[0]

        self.install("unconfirmed", "review", code=1)
        self.assertEqual(due(), 0)
        self.install("B", "review")
        deadline = time.monotonic() + 3
        while due() == 0:
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.02)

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

    def limited_core(self, size):
        return subprocess.Popen(["/usr/bin/python3", "-I", "-c", """
import os, resource, signal, sys
size = int(sys.argv[3])
resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
os.execv(sys.argv[1], [sys.argv[1], "serve", "--profile", sys.argv[2], "--trial"])
""", self.fixture.env["TEST_CORE"], self.profile, str(size)], env=self.fixture.env)

    def retry_first_launch(self, limit):
        tree = self.interrupt_install("A", "after selection")
        path = self.profile / "pages.sqlite"
        with self.limited_core(limit) as core:
            self.assertEqual(core.wait(timeout=5), -signal.SIGXFSZ)
        self.assertEqual(path.stat().st_size, limit)
        if limit:
            self.assertTrue((self.profile / "pages.sqlite-journal").is_file())
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(tree)
        self.assertFalse(list(self.fixture.root.glob("backup-*.sqlite")))

    def test_selected_empty_database(self):
        self.retry_first_launch(0)

    def test_selected_partial_database(self):
        self.retry_first_launch(4096)

    def test_selected_desktop_lock_without_control(self):
        tree = self.interrupt_install("A", "after selection")
        lock = self.profile / "SingletonLock"
        with subprocess.Popen(["/usr/bin/cat"], stdin=subprocess.PIPE, env=self.fixture.env) as peer:
            target = f"{socket.gethostname()}-{peer.pid}"
            lock.symlink_to(target)
            self.install("B", code=1)
            self.assertIsNone(peer.poll())
            self.assertFalse((self.profile / "starts").exists())
            peer.kill()
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(tree)
        self.assertEqual(os.readlink(lock), target)

    def test_upgrade_recovers_growth_before_backup(self):
        _, committed = self.interrupt_growth()
        tree = self.install("B")
        self.owner(tree)
        backup, = self.fixture.root.glob("backup-*.sqlite")
        for path in (backup, self.profile / "pages.sqlite"):
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                self.assertEqual(db.execute("SELECT * FROM pages").fetchall(), committed)

    def interrupt_growth(self):
        tree = self.install("A")
        self.stop()
        path = self.profile / "pages.sqlite"
        with closing(sqlite3.connect(path)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=DELETE").fetchone(), ("delete",))
            committed = db.execute("SELECT * FROM pages").fetchall()
            revision, = db.execute("SELECT revision FROM pages WHERE id=42").fetchone()
            pages, = db.execute("PRAGMA page_count").fetchone()

        # Stop only the real writer on its first append, after page 1 changed.
        size = path.stat().st_size
        cli = Path(self.fixture.env["TEST_CORE"]).with_name("rig")
        with self.limited_core(size) as core:
            try:
                deadline = time.monotonic() + 4
                while subprocess.run([cli, "core", "status", "--profile", self.profile],
                                     capture_output=True).returncode:
                    self.assertIsNone(core.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.02)
                result = subprocess.run([cli, "page", "write", "42", "--revision", str(revision),
                                         "--profile", self.profile], input=b"x" * 131072, timeout=5,
                                        capture_output=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(core.wait(timeout=5), -signal.SIGXFSZ)
            finally:
                if core.poll() is None:
                    core.kill()
        self.assertEqual(path.stat().st_size, size)
        self.assertGreater(int.from_bytes(path.read_bytes()[28:32], "big"), pages)
        return tree, committed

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
        launcher.write_text(launcher.read_text().replace("STARTUP = 2", "STARTUP = 0.5"))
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
        self.assertFalse(self.record.exists())
        self.assertIsNone(self.dispatcher["core_pid"](a, self.profile))

    def test_core_failure_preserves_window(self):
        self.install("A")
        tool = self.fixture.home / "manager/systemd-run"
        tool.write_text(tool.read_text().replace("        with subprocess.Popen(command,",
            "        with subprocess.Popen(['/usr/bin/false'],"))
        b = self.install("B", code=1)
        self.assertIn("Active: B", self.manage("status"))
        self.assertEqual((self.fixture.home / "attempts").read_text().split(), ["started"] * 4)
        rows = [json.loads(line) for line in (self.profile / "logs/core.log").read_text().splitlines()]
        self.assertEqual([row["event"] for row in rows], ["start", "ready", "stop"] + ["failed"] * 3)
        self.assertEqual(len({row["run"] for row in rows}), 4)
        for path in (self.profile / "logs").iterdir():
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.fixture.call(self.fixture.bin / "rig", "core", "status", "--profile",
                          self.profile, code=1)
        shutil.copy(Path(__file__).with_name("fixture-manager.py"), tool)
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(b)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A", "B"])
        self.assertEqual((self.profile / "closes").read_text().split(), ["A"])

    def test_interrupted_trial_cannot_block_old_session(self):
        a = self.install("A")
        b = self.prepare("B", "gated")
        paused = b / "paused"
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
                self.assertIn("Active: A", self.manage("status"))
                self.fixture.call(self.fixture.bin / "Rig")
                self.owner(a)
            finally:
                (b / "resume").touch()
            self.assertTrue(select.select([child], [], [], 3)[0])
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
        self.assertIn("Active: B", self.manage("status"))
        self.assertEqual((self.profile / "starts").read_text().split(), list("ABBB"))

    def test_broken_candidate(self):
        old = self.install("A")
        cases = ("exit", "broken-core", "trial-core", "crash")
        for mode in cases:
            with self.subTest(mode=mode):
                tree = self.install(mode, mode, code=1)
                if mode == "trial-core":
                    self.assertIn("--trial", (tree / "target/debug/rig-core.trial").read_text())
                self.assertIn("Active: A", self.manage("status"))
                self.owner(old)
        self.assertEqual((self.profile / "starts").read_text().split(), ["A"] * (len(cases) + 1))

    def test_trial_exit_failure_cannot_select_the_release(self):
        old = self.install("A")
        self.install("B", "bad-shutdown", code=1)
        self.assertIn("Active: A", self.manage("status"))
        self.owner(old)

    def test_real_editor_must_report_ready_during_install(self):
        self.install("A")
        target = self.install("B", "early-close", code=1)
        self.assertIn("Active: B", self.manage("status"))
        # The selected Core is independent of a window that exited early.
        self.owner(target)
        self.assertEqual(len(list(self.fixture.root.glob("backup-*.sqlite"))), 1)
        (target / "mode").write_text("ok")
        self.fixture.call(self.fixture.bin / "Rig")
        self.owner(target)

    def test_wrong_response(self):
        for mode in ("nonce", "release", "pid", "profile", "peer"):
            with self.subTest(mode=mode):
                self.install(mode, mode, code=1)
                self.assertFalse(self.record.exists())
                self.assertFalse((self.profile / "pages.sqlite").exists())

    def test_missing_version_proof_keeps_active_editor(self):
        original = self.install("A")
        prior = self.owner(original)
        target = self.prepare("B", "ok")
        (target / "target/debug/rig-core").write_text("#!/bin/sh\nexit 12\n")
        self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool, "B", code=1)
        self.assertEqual(self.owner(original), prior)
        self.assertFalse((self.profile / "closes").exists())
        self.assertFalse(list(self.fixture.root.glob("backup-*.sqlite")))

    def test_no_exit(self):
        self.install("A")
        (self.profile / "linger").touch()
        self.install("B", code=1)
        self.assertIn("Active: A", self.manage("status"))
        self.assertEqual((self.profile / "starts").read_text().split(), ["A"])

    def test_timeout(self):
        self.install("A")
        self.install("late", "timeout", code=1)
        self.assertIn("Active: A", self.manage("status"))
        self.assertEqual((self.profile / "starts").read_text().split(), ["A", "A"])

    def previous_release(self):
        tree = self.install("A")
        self.stop()
        # Use the real install baseline, so adding a migration never requires
        # reverse-engineering the preceding schema in this restore fixture.
        database = self.profile / "pages.sqlite"
        baseline = self.profile / "baseline.sqlite"
        baseline.write_bytes(schema(6))
        with closing(sqlite3.connect(baseline)) as db:
            db.executescript("""
                INSERT INTO pages(id,token,title,body) VALUES(42,'test','Title','Before λ');
                INSERT INTO pages(id,token,title) VALUES(43,'keep','Retained');
                INSERT INTO conversations(rig,cwd,account,root,page) VALUES('old','nodes/42','a','r',42);
            """)
        baseline.replace(database)
        (tree / "target/debug/rig-core").write_text('#!/bin/sh\nif [ "$1" = backup ]; then exec "$TEST_CORE" "$@"; fi\ntest "$1" = schema && echo 6\n')
        launcher = tree / "launcher"
        launcher.write_text(launcher.read_text().replace(
            '        prove(tree, int(args[1]))',
            '        assert int(args[1]) == 6 and int.from_bytes(sys.stdin.buffer.read(64)[60:], "big") == 6'))
        return database

    def boards(self):
        with closing(sqlite3.connect(self.profile / "pages.sqlite")) as db, db:
            generation, = db.execute("SELECT generation FROM app_catalog").fetchone()
            root = self.profile / "apps" / generation
            for node, name, version in [(71, "Work", "1"), (72, "Kitchen", "2")]:
                db.execute("INSERT INTO pages(id,token,title) VALUES(?,?,?)", (node, name, name))
                db.execute("INSERT INTO app_releases VALUES('board',?,'Board',1,NULL,1)", (version,))
                bundle = root / "versions/board" / version
                (bundle / "frontend").mkdir(parents=True)
                (bundle / "rig.json").write_text(json.dumps(dict(
                    id="board", name="Board", format=1, version=version)))
                (bundle / "frontend/index.html").write_text("Board " + version)
                db.execute("INSERT INTO app_instances VALUES(?,?,'board','1',1,'app',1)", (name, node))
                instance = root / "instances" / name
                (instance / "data-live").mkdir(parents=True)
                (instance / "data-live/value").write_text(name + " ideas")
                (instance / "data-old").mkdir()
                (instance / ".active-pin.json").write_text(json.dumps(dict(
                    id="board", version=version, generation="data-live", requestId=name)))
                (instance / ".active-pin.json").chmod(0o600)
                (instance / ".command-a.json").write_text(json.dumps({"key": name + "-key"}))
            # The second pin is durable, but Core hasn't received the receipt.
            db.execute("""INSERT INTO app_requests VALUES(
                'Kitchen','switch','Kitchen',72,'board','2','app',1,'pending',NULL,'{}')""")
        return root

    def test_app_rollback(self):
        previous = self.install("A")
        self.stop()
        root = self.boards()
        # The older launcher may prove and start the target, never mutate the profile.
        with (previous / "launcher").open("a") as launcher:
            launcher.write("\ndef switch_desktop(*args): raise SystemExit(53)\n")
        self.install("B")
        self.stop()
        work = root / "instances/Work"
        kitchen = root / "instances/Kitchen"
        (work / "data-live/value").write_text("new Work notes")
        with socket.socket(socket.AF_UNIX) as sock:
            fd = os.open(kitchen, os.O_DIRECTORY)
            try:
                sock.bind(f"/proc/self/fd/{fd}/backend-stale.sock")
                # Stand in for a surviving child holding the inherited directory.
                with subprocess.Popen(["/usr/bin/flock", "-x", str(kitchen), "/bin/sh", "-c",
                                       "echo locked; read done"], stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE) as child:
                    self.assertEqual(child.stdout.readline(), b"locked\n")
                    backups = set(self.fixture.root.glob("backup-*"))
                    self.manage("rollback", code=1)
                    self.assertEqual(set(self.fixture.root.glob("backup-*")), backups)
                    self.assertIn("Active: B", self.manage("status"))
                    child.communicate(b"done\n", timeout=5)
            finally:
                os.close(fd)
        with patch("shutil.copytree", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(OSError, "disk full"):
                self.dispatcher["deploy"](["rollback"])
        self.assertEqual(set(self.fixture.root.glob("backup-*")), backups)
        self.assertIn("Active: B", self.manage("status"))
        self.manage("rollback")
        self.owner(previous)
        self.assertEqual((work / "data-live/value").read_text(), "new Work notes")
        self.assertFalse(any(self.fixture.root.glob("backup-*.sqlite.apps/**/backend-*")))

    def test_interrupted_app_restore(self):
        previous = self.install("A")
        self.stop()
        root = self.boards()
        active = self.install("B")
        self.stop()
        original, = self.fixture.root.glob("backup-*.sqlite")
        archive = self.dispatcher["app_archive"](original)
        inventory = self.dispatcher["inventory"]
        before = original.read_bytes(), inventory(archive)
        # Emulate a future schema bump without inventing a second migration.
        # Only the initial generation needs a downgrade.
        record = json.loads(self.record.read_text())
        record["migration"] = dict(backup=original.name, release="B")
        self.record.write_text(json.dumps(record) + "\n")
        with (active / "launcher").open("a") as launcher:
            launcher.write(f"""
backup_original = backup_profile
def backup_profile(*args):
    version, path = backup_original(*args)
    with closing(sqlite3.connect(path)) as db:
        if app_generation(db, version) == {root.name!r}:
            version += 1
    return version, path
""")
        (root / "instances/Work/data-live/value").write_text("new Work notes")
        consent = "RESTORE " + original.name + "\n"
        missing = archive.with_suffix(".unavailable")
        archive.rename(missing)
        self.manage("rollback", input=consent, code=1)
        self.assertIn("Active: B", self.manage("status"))
        missing.rename(archive)
        self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool, "interrupt",
                          input=consent, code=44)
        self.assertIn("Pending: A rollback", self.manage("status", code=1))
        retry = """
import os, runpy, sys
from pathlib import Path
tool, fault = sys.argv[1:]
g = runpy.run_path(tool)
sync, replace = os.fsync, os.replace
synced = False
def profile_sync(fd):
    global synced
    if Path(os.readlink(f"/proc/self/fd/{fd}")) == g["environment_profile"]():
        if fault == "fail":
            raise OSError("could not sync profile")
        synced = True
    return sync(fd)
def publish(src, dest):
    if dest == g["ACTIVE"]:
        assert synced
    replace(src, dest)
os.fsync, os.replace = profile_sync, publish
g["deploy"](["rollback"])
"""
        self.fixture.call("/usr/bin/python3", "-I", "-c", retry, self.tool, "fail", code=1)
        self.assertIn("Pending: A rollback", self.manage("status", code=1))
        self.fixture.call("/usr/bin/python3", "-I", "-c", retry, self.tool, "pass")
        self.owner(previous)
        catalog = json.loads(self.fixture.call(previous / "target/debug/rig", "app", "list",
                                               "--profile", self.profile))
        self.assertNotEqual(catalog["generation"], root.name)
        restored = root.parent / catalog["generation"]
        self.assertEqual(inventory(restored), inventory(archive / root.name))
        for name, version in (("Work", "1"), ("Kitchen", "2")):
            folder = restored / "instances" / name
            self.assertEqual(json.loads((folder / ".active-pin.json").read_bytes())["version"], version)
            self.assertEqual((folder / "data-live/value").read_text(), name + " ideas")
            self.assertEqual(json.loads((folder / ".command-a.json").read_bytes())["key"], name + "-key")
        self.assertEqual((root / "instances/Work/data-live/value").read_text(), "new Work notes")
        self.assertEqual(before, (original.read_bytes(), inventory(archive)))

    def test_rollback_requires_consent_for_the_exact_backup(self):
        database = self.previous_release()
        active = self.install("B")
        current = self.dispatcher["schema"](active)
        self.boards()
        with closing(sqlite3.connect(database)) as db, db:
            db.execute("UPDATE pages SET body='Unsent thought',deleted=1 WHERE id=43")
            db.execute("INSERT INTO pages(id,token,title) VALUES(44,'new','New')")
        saved = self.record.read_bytes()
        backup = self.fixture.root / json.loads(saved)["migration"]["backup"]
        when = datetime.fromtimestamp(backup.stat().st_mtime, timezone.utc).isoformat(timespec="seconds")
        for refusal in ("", "RESTORE another.sqlite\n"):
            prompt = self.manage("rollback", input=refusal, code=1)
            for detail in (when, "Pages removed: #44, #71, #72", "No apps will be selected",
                           "Current apps saved at", "Pages reverted: #42, #43",
                           "Pages reinstated: #43", "RESTORE " + backup.name):
                self.assertIn(detail, prompt)
            self.assertEqual(self.record.read_bytes(), saved)

        def contents(path):
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                return (db.execute("PRAGMA user_version").fetchone()[0],
                        db.execute("SELECT id,body,deleted FROM pages ORDER BY id").fetchall())

        latest = contents(database)
        self.assertEqual(latest, (current, [(42, "Dirty Ω", None), (43, "Unsent thought", 1), (44, "", None),
                                            (71, "", None), (72, "", None)]))
        old = set(self.fixture.root.glob("backup-*.sqlite"))
        self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool, "interrupt",
                          input="RESTORE " + backup.name + "\n", code=44)
        self.assertIn("Pending: A rollback", self.manage("status", code=1))
        denied = self.fixture.call(active / "target/debug/rig-core", "serve",
                                   "--profile", self.profile, code=1)
        self.assertIn("activation is pending", denied)
        self.assertEqual(contents(database), (6, [(42, "Before λ", None), (43, "", None)]))
        self.assertEqual(contents(database), contents(backup))
        retained, = set(self.fixture.root.glob("backup-*.sqlite")) - old
        self.assertEqual(contents(retained), latest)
        with closing(sqlite3.connect(retained)) as db:
            generation, = db.execute("SELECT generation FROM app_catalog").fetchone()
            self.dispatcher["verified_apps"](db, retained, generation)

    def test_failed_trial_migrates_only_its_copy(self):
        database = self.previous_release()
        before = database.read_bytes()
        self.install("B", "exit", code=1)
        self.assertIn("Active: A", self.manage("status"))
        self.assertEqual(database.read_bytes(), before)
        self.assertFalse(json.loads(self.record.read_bytes())["migration"])
        current = self.dispatcher["schema"](self.install("C"))
        with closing(sqlite3.connect(database)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (current,))
            self.assertEqual(db.execute("SELECT rig,node FROM links").fetchall(), [("old", 42)])
            self.assertEqual(db.execute("SELECT body FROM pages WHERE id=42").fetchone(), ("Before λ",))

    def test_schema_and_profile(self):
        supported = self.dispatcher["schema"](self.install("A"))
        self.stop()
        with closing(sqlite3.connect(self.profile / "pages.sqlite")) as db, db:
            db.execute(f"PRAGMA user_version={supported + 1}")
            self.install("B", code=1)
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (supported + 1,))
            db.execute(f"PRAGMA user_version={supported}")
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
