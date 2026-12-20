"""Run installed commands in a disposable home with real Linux peers and SQLite."""

import contextlib
import fcntl
import json
import os
import signal
import sqlite3
import subprocess
import time
import unittest
from pathlib import Path

import test_launcher


# Replace only the expensive build. Keep selection, process control and storage.
SWITCH = """
import os, runpy, sys
tool, name = sys.argv[1:]
g = runpy.run_path(tool)["deploy"].__globals__
g["stage"] = lambda activate: name
g["STARTUP"] = 1
g["DRAIN"] = 1
if name == "unconfirmed":
    save = g["Selection"].save
    def fail(selection):
        if not selection.pending:
            raise OSError("confirmation failed")
        save(selection)
    g["Selection"].save = fail
if name == "interrupt":
    g["subprocess"].Popen = lambda *a, **kw: os._exit(44)
g["deploy"]([] if name != "interrupt" else ["rollback"])
"""

PEER = r'''#!/usr/bin/python3 -I
import json, os, socket, sqlite3, subprocess, sys, uuid, time
from pathlib import Path

p = Path(os.environ["RIG_PROFILE_DIR"])
tree = Path(sys.argv[1]).parent.parent
mode = (tree / "mode").read_text()
with (p / "starts").open("a") as log:
    print(tree.name, file=log)
if mode == "peer" and os.fork():
    os.wait()
    sys.exit()
database = p / "pages.sqlite"
subprocess.run([os.environ["TEST_CORE"], database], stdin=subprocess.DEVNULL, check=True)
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
        core = Path(__file__).resolve().parents[1] / "target/debug/rig-pages"
        self.assertTrue(core.is_file(), "Run cargo build --frozen -p rig-pages first")
        f.env["TEST_CORE"] = str(core)
        self.tool = f.bin / "rig-deploy"
        self.record = f.root / "active"
        self.addCleanup(self.stop)

    def stop(self):
        (self.profile / "linger").unlink(missing_ok=True)
        (self.profile / "veto").unlink(missing_ok=True)
        if self.profile.is_dir():
            (self.profile / "allow").touch()
        if self.record.exists():
            state = json.loads(self.record.read_bytes())
            name = state["pending"] or state["active"]
            self.fixture.call("/usr/bin/python3", "-I", "-c",
                              'import runpy,sys; from pathlib import Path; '
                              'runpy.run_path(sys.argv[1])["close_desktop"](Path(sys.argv[2]),sys.argv[3])',
                              self.tool, self.profile, name)

    def install(self, name, mode="ok", code=0):
        tree = self.fixture.build(name)
        self.write_sidebar(tree / "desktop/sidebar", name)
        (tree / "schema").write_text("6\n")
        (tree / "mode").write_text(mode)
        (tree / "node_modules/electron/dist/electron").write_text(PEER)
        self.fixture.call("/usr/bin/python3", "-I", "-c", SWITCH, self.tool, name, code=code)
        return tree

    def adopt_sidebar(self):
        f = self.fixture
        f.env["PATH"] = f"{f.bin}:/usr/bin"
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
                         f'export const source = {{"binary": "{self.fixture.bin}/rig-pages"}};\n')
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
            [self.tool, "dev", "herdr"], cwd=f.checkout, env=f.env,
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
                watcher.wait(timeout=4)
        output = log.read_bytes()
        self.assertEqual(watcher.returncode, 0, output)
        self.assertEqual(output.count(b"Published "), 2, output)
        self.assertIn(b"Sidebar update failed", output)
        self.install("failed", "exit", code=1)
        self.assertEqual(main.read_text(), "fixed")
        self.assertIn("Active: A", self.manage("status"))

    def test_first_move_and_alias_chain(self):
        old = self.fixture.home / "checkout/.rig/desktop"
        old.mkdir(parents=True)
        db = old / "pages.sqlite"
        subprocess.run([self.fixture.env["TEST_CORE"], db], check=True,
                       stdin=subprocess.DEVNULL, env=self.fixture.env)
        with sqlite3.connect(db) as connection:
            connection.executescript("""
                INSERT INTO pages(id,token,body) VALUES (42,'p','Ω');
                INSERT INTO conversations(number,rig,page,cwd,account,root,session,nonce,pin)
                    VALUES (7,'rig-id',42,'/external','test','/root','saved','nonce','pin');
            """)
        receipt = old / ".receipt"
        receipt.write_bytes(b"claim")
        identity = old.stat().st_ino, db.stat().st_ino, receipt.stat().st_ino
        original = db.read_bytes()
        self.manage("move-profile", old, self.profile)
        self.assertFalse(self.record.exists())
        marker = self.profile / ".rig-profile.json"
        data = json.loads(marker.read_bytes())
        self.assertEqual(data["aliases"], [str(old)])
        self.assertEqual(data["inode"], str(identity[0]))
        self.assertEqual(marker.stat().st_mode & 0o777, 0o600)
        backup, = self.fixture.root.glob("backup-*.sqlite")
        with sqlite3.connect(backup) as connection:
            self.assertEqual(connection.execute("SELECT body FROM pages").fetchall(), [("Ω",)])
        target = self.fixture.home / "next"
        for invalid in (b"unrelated", json.dumps(dict(data, id="00000000-0000-0000-0000-000000000000")).encode()):
            marker.write_bytes(invalid)
            self.manage("move-profile", self.profile, target, code=1)
            self.assertEqual(marker.read_bytes(), invalid)
        marker.write_text(json.dumps(data))
        self.manage("move-profile", self.profile, target)
        data["aliases"].append(str(self.profile))
        self.assertEqual(json.loads(marker.read_bytes()), data)
        self.assertEqual(old.resolve(strict=True), target)
        self.assertEqual(identity, (target.stat().st_ino, db.stat().st_ino, receipt.stat().st_ino))
        self.assertEqual(db.read_bytes(), original)
        self.assertEqual(receipt.read_bytes(), b"claim")
        copied = self.fixture.home / "copied"
        copied.mkdir()
        (copied / marker.name).write_bytes(marker.read_bytes())
        (copied / marker.name).chmod(0o600)
        (copied / db.name).write_bytes(original)
        self.profile.unlink()
        self.profile.symlink_to(copied)
        self.manage("move-profile", copied, old.parent / "other", code=1)
        self.profile.unlink()
        self.profile.symlink_to(target)
        old.unlink()
        old.symlink_to(target)
        self.manage("move-profile", target, old.parent / "other", code=1)

    def test_move_refusals(self):
        self.install("A")
        target = self.fixture.home / "other"
        original = self.record.read_bytes()

        def refused():
            self.manage("move-profile", self.profile, target, code=1)
            self.assertFalse(self.profile.is_symlink())
            self.assertFalse((self.profile / ".rig-profile.json").exists())
            self.assertEqual(self.record.read_bytes(), original)

        refused()  # Live desktop control socket, even without SingletonLock.
        self.assertFalse((self.profile / "closes").exists())
        self.stop()
        self.assertEqual((self.profile / "closes").read_text().split(), ["A"])
        lock = self.profile / "SingletonLock"
        lock.symlink_to("unverified")
        refused()
        lock.unlink()
        with contextlib.ExitStack() as stack:
            fd = os.open(self.profile, os.O_DIRECTORY)
            stack.callback(os.close, fd)
            fcntl.flock(fd, fcntl.LOCK_EX)
            refused()
        git = self.profile / "nodes/42/work/.git"
        git.parent.mkdir(parents=True)
        git.write_text("gitdir: external")
        refused()
        git.unlink()
        (git / "worktrees").mkdir(parents=True)
        refused()
        (git / "worktrees").rmdir()
        target.symlink_to(target)
        refused()
        self.assertEqual(target.readlink(), target)
        target.unlink()
        target.mkdir()
        refused()
        target.rmdir()
        with sqlite3.connect(self.profile / "pages.sqlite") as db:
            db.execute("PRAGMA user_version=7")
            refused()
            db.execute("PRAGMA user_version=6")
        for change in (dict(operation="upgrade", pending="B"), dict(profile=str(target))):
            state = dict(json.loads(original), **change)
            self.record.write_text(json.dumps(state) + "\n")
            self.manage("move-profile", self.profile, target, code=1)
            self.assertEqual(json.loads(self.record.read_bytes()), state)
            self.record.write_bytes(original)
        self.manage("move-profile", self.profile, self.profile / "nested", code=1)
        self.manage("move-profile", self.profile, self.profile / ".." / "other", code=1)
        self.assertFalse(target.exists())
        self.assertFalse(self.profile.is_symlink())

    def test_move_interruption(self):
        self.install("A")
        self.install("B")
        self.stop()
        original = json.loads(self.record.read_bytes())
        target = self.fixture.home / "destination"
        interrupt = """
import os, runpy, sys
tool, point, source, target = sys.argv[1:]
g = runpy.run_path(tool)["deploy"].__globals__
rename = g["rename_linux"]
def stop(*args):
    if point == "error":
        raise PermissionError("exchange refused")
    if point == "after":
        rename(*args)
    os._exit(44)
g["rename_linux"] = stop
g["deploy"](["move-profile", source, target])
"""
        self.fixture.call("/usr/bin/python3", "-I", "-c", interrupt, self.tool,
                          "error", self.profile, target, code=1)
        self.assertFalse(os.path.lexists(target))
        self.assertFalse((self.profile / ".rig-profile.json").exists())
        for point in ("before", "after"):
            self.fixture.call("/usr/bin/python3", "-I", "-c", interrupt, self.tool,
                              point, self.profile, target, code=44)
            self.assertEqual(json.loads(self.record.read_bytes()), original)
            if point == "before":
                self.assertEqual(target.readlink(), target)
                target.unlink()
                target.write_text("occupied")
                self.manage("move-profile", self.profile, target, code=1)
                self.assertEqual(target.read_text(), "occupied")
                target.unlink()
        self.assertEqual(self.profile.readlink(), target)
        for _ in range(2):
            self.manage("move-profile", self.profile, target)
            self.assertEqual(json.loads(self.record.read_bytes()), dict(original, profile=str(target)))
        self.profile = target
        self.fixture.env["RIG_PROFILE_DIR"] = str(target)
        self.manage("rollback")
        self.assertIn("Active: A", self.manage("status"))

    def test_upgrade_and_rollback(self):
        a = self.install("A")
        database = self.profile / "pages.sqlite"
        with sqlite3.connect(database) as db:
            db.executescript("""
                INSERT INTO pages(id, token, body) VALUES (42, 'test', 'Original');
                INSERT INTO conversations(number,rig,page,cwd,account,root,session)
                    VALUES (7,'rig-id',42,'/work','test','/root','saved-session');
                CREATE TABLE extension(value TEXT);
                INSERT INTO extension VALUES ('unchanged');
            """)

        def preserved(path):
            with sqlite3.connect(path) as db:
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
        with sqlite3.connect(self.profile / "pages.sqlite") as db:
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
        with sqlite3.connect(self.profile / "pages.sqlite") as db:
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
