"""Private Core, two release trees and a disposable local Git remote."""
import fcntl
import os
import runpy
import sqlite3
import sys
import unittest
from contextlib import closing, redirect_stdout, redirect_stderr
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import test_activation


class Release(unittest.TestCase):
    def setUp(self):
        fixture = self.lab = test_activation.Activation()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        repo = fixture.fixture.checkout
        original = Path.cwd()
        os.chdir(repo)
        self.addCleanup(os.chdir, original)
        self.ship = runpy.run_path(str(Path(__file__).resolve().with_name("rig-release")))["release"]
        self.api = api = self.ship.__globals__
        self.d = api["deploy"]
        remote = api["REMOTE"] = str(repo.parent / "remote.git")
        self.git = git = api["git"]
        git("init", "-q", "-b", "main")
        git("config", "user.name", "Test")
        git("config", "user.email", "test@example.invalid")
        git("init", "--bare", "-q", remote)
        git("remote", "add", "origin", remote)
        self.old = self.commit("first")
        git("push", "origin", "main")
        self.mid = self.commit("second")
        self.new = self.commit("third")
        self.previous = fixture.install(self.old + "-start")
        self.profile = fixture.profile
        self.file = self.profile / "pages.sqlite"
        self.private = "A private document containing nine unique words about a sailing expedition"
        with closing(sqlite3.connect(self.file)) as db, db:
            db.execute("INSERT INTO pages(id,token,body) VALUES(7,'seven',?)", (self.private,))
            db.execute("""INSERT INTO conversations(number,rig,cwd,account,root)
                VALUES(7,'rig-seven','/work','test','/root')""")
            db.execute("INSERT INTO draft(rig,text) VALUES('rig-seven','keep me')")
            db.execute("""INSERT INTO conversations(number,rig,cwd,account,root)
                VALUES(8,'first','conversations/first','','')""")
            db.execute("INSERT INTO node_draft(node,request,text,edit) VALUES(7,'first','unsent question for the harbour schedules','first')")
        self.d.stage = lambda: fixture.prepare(self.api["local"]() + "-build", "ok").name

    def commit(self, line):
        Path("one").write_text(line)
        self.git("add", "one")
        self.git("commit", "-q", "-m", "example")
        return self.api["local"]()

    def run_ship(self, expected=1):
        result = StringIO()
        with redirect_stdout(result), redirect_stderr(result):
            code = self.ship()
        log = result.getvalue()
        self.assertNotIn(self.private, log)
        self.assertNotIn("keep me", log)
        self.assertEqual(code, expected, log)
        self.assertIn("Selected ", log)
        return log

    def test_exact_draft_upgrade(self):
        path = self.file.parent / "prior" / "pages.sqlite"
        path.parent.mkdir()
        path.write_bytes(test_activation.schema(24))
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript("""INSERT INTO pages(token,title) VALUES('a','  Ferry  '),('b','');
                INSERT INTO conversations(number,rig,cwd,account,root) VALUES(6,'existing','work','local','root');
                INSERT INTO node_draft VALUES(2,'b','two'),(1,'a','one');""")
        rollback = {}
        latest = self.d.schema(self.previous)
        with patch.object(self.d, "schema", side_effect=[24, latest]):
            expected = self.api["rehearse"](path, self.previous, self.previous,
                                             opening=False, rollback=rollback)
        self.api["compare"](rollback, self.api["inspect"](path, 24))
        migrated = self.api["migrate"](self.previous, path, latest, expected)
        self.api["compare"](expected, migrated)
        upgraded = path.read_bytes()
        for sql in ("UPDATE conversation_names SET name='Wrong'",
                    "UPDATE conversations SET cwd='elsewhere' WHERE rig='a'",
                    "UPDATE conversations SET root='other' WHERE rig='existing'",
                    "INSERT INTO conversations(rig,cwd,account,root) VALUES('extra','','','')",
                    "UPDATE node_draft SET text='changed'"):
            with self.subTest(sql=sql), closing(sqlite3.connect(path)) as db:
                db.execute(sql)
                db.commit()
                with self.assertRaises(self.api["Stop"]):
                    self.api["compare"](expected, self.api["inspect"](path, latest, expected))
                # Restore independent inputs for the next corruption.
            path.write_bytes(upgraded)

    def test_publish_after_last_save(self):
        result = self.run_ship(0)
        self.assertIn("push verified", result)
        self.assertEqual((self.profile / "app-checks").read_text().split(), ["normal", "1", "normal"])
        self.assertEqual(result.count("Scanned "), 2)
        self.assertEqual(self.api["tip"](), self.new)
        self.lab.owner(self.d.release(self.d.selected()))
        with closing(sqlite3.connect(self.file)) as db:
            self.assertEqual(db.execute("SELECT body FROM pages WHERE id=42").fetchone(), ("Dirty Ω",))
            self.assertEqual(db.execute("SELECT text FROM draft").fetchone(), ("keep me",))
            self.assertEqual(db.execute("SELECT text FROM node_draft").fetchone(), ("unsent question for the harbour schedules",))
        self.assertTrue(list(self.d.ROOT.glob("backup-*.sqlite")))

    def test_closed_window(self):
        self.d.close_desktop(self.profile, self.previous.name)
        self.run_ship(0)
        self.assertFalse(self.d.desktop_locked(self.profile / "SingletonLock"))
        self.assertFalse(self.d.close_desktop(self.profile, self.d.selected()))
        self.run_ship(0)

    def test_closed_window_after_rollback(self):
        self.d.close_desktop(self.profile, self.previous.name)
        check = self.api["health"]
        def reject(profile, tree, before):
            if tree != self.previous:
                raise ValueError()
            check(profile, tree, before)
        with patch.dict(self.api, health=reject):
            self.assertIn("Previous release restored", self.run_ship())
        self.assertFalse(self.d.close_desktop(self.profile, self.previous.name))

    def test_stops_before_activation(self):
        def fail(*args):
            raise RuntimeError(self.private)
        for field in ("stage", "trial", "backup_profile"):
            self.d.stage = lambda: self.lab.prepare(self.new + "-" + field, "ok").name
            owner = self.d.switch_desktop.__globals__ if field == "backup_profile" else vars(self.d)
            with self.subTest(field=field), patch.dict(owner, {field: fail}):
                self.assertIn({"stage": "at stage", "trial": "at private rehearsal",
                               "backup_profile": "at drain and backup"}[field], self.run_ship())
                self.assertEqual(self.d.selected(), self.previous.name)
                self.assertEqual(self.api["tip"](), self.old)

    def test_refusal(self):
        (self.profile / "veto").touch()
        self.assertIn("drain and backup", self.run_ship())
        self.assertEqual(self.d.selected(), self.previous.name)
        self.assertEqual(self.api["tip"](), self.old)

    def test_after_publication(self):
        self.lab.boards()
        with (self.previous / "launcher").open("a") as launcher:
            launcher.write("\ndef switch_desktop(*args): raise SystemExit(53)\n")
        inspect = self.api["inspect"]
        def missing_draft(source, version, baseline=None):
            observed = inspect(source, version, baseline)
            if source == self.file and self.d.selected() != self.previous.name:
                observed["draft"] = set()
            return observed
        with patch.dict(self.api, inspect=missing_draft):
            result = self.run_ship()
            self.assertIn("Lost draft", result)
            self.assertIn("Previous release restored", result)
        self.assertEqual(self.api["tip"](), self.old)
        self.lab.owner(self.previous)
        self.assertEqual((self.profile / "app-checks").read_text().split(), ["normal", "1", "1", "normal"])
        pairs = list(self.d.ROOT.glob("backup-*.sqlite.apps"))
        self.assertEqual(len(pairs), 2)
        for archive in pairs:
            self.assertEqual(next(archive.glob("*/instances/Work/data-live/value")).read_text(), "Work ideas")

    def test_secret_stops_before_staging(self):
        self.commit("token=" + "invented_fixture")
        self.commit("removed")
        with patch.object(self.d, "stage") as stage:
            self.assertIn("possible private", self.run_ship())
            stage.assert_not_called()

    def test_unchanged_published_line(self):
        self.check_published_line(self.private)

    def test_published_secret_like_line(self):
        self.check_published_line("token=" + "invented_fixture")

    def check_published_line(self, line):
        published = self.commit(line + "\nheading")
        changed = self.commit(line + "\nchanged")
        self.api["scan"](self.file, published, changed)
        added = self.commit(line + "\nchanged\n" + line)
        with self.assertRaisesRegex(self.api["Stop"], "possible private"):
            self.api["scan"](self.file, published, added)

    def test_private_merge_resolution_and_side_history(self):
        self.check_merge_history(self.private)

    def test_secret_in_side_history_and_merge_resolution(self):
        self.check_merge_history("token=" + "invented_fixture")

    def check_merge_history(self, line):
        self.git("switch", "-qc", "side")
        self.commit(line)
        self.commit("clean again")
        self.git("switch", "-q", "main")
        self.git("merge", "-q", "--no-ff", "-m", "merge", "side")
        with self.assertRaisesRegex(self.api["Stop"], "possible private"):
            self.api["scan"](self.file, self.new, self.api["local"]())
        before = self.api["local"]()
        self.git("switch", "-qc", "other")
        self.commit("other")
        self.git("switch", "-q", "main")
        self.git("merge", "-q", "--no-commit", "--no-ff", "other")
        self.commit("+++ " + line)
        with self.assertRaisesRegex(self.api["Stop"], "possible private"):
            self.api["scan"](self.file, before, self.api["local"]())

    def test_intermediate_private_commit(self):
        self.commit(self.private)
        self.commit("removed")
        self.assertIn("possible private", self.run_ship())
        self.assertEqual(self.api["tip"](), self.old)

    def test_corrected_history(self):
        short = "Confidential Acorn launch budget"
        with closing(sqlite3.connect(self.file)) as db, db:
            db.execute("UPDATE draft SET text=?", (short,))
        for line in ("// " + short, "// unsent question for the harbour schedules", "API_KEY=" + "aVeryLongSecretValue",
                     "PASSWORD=" + "correct.horse.battery.staple!",
                     "SERVICE_API_KEY=" + "aVeryLongSecretValue"):
            self.commit(line)
            self.commit("removed")
            self.assertNotIn(line, log := self.run_ship())
            self.assertIn("possible private", log)
            self.assertEqual(self.d.selected(), self.previous.name)
            self.assertEqual(self.api["tip"](), self.old)
            self.git("switch", "-qC", "main", self.new)
        self.commit("corrected")
        self.run_ship(0)
        self.assertEqual(self.api["tip"](), self.api["local"]())

    def test_first_observation_before_health(self):
        with closing(sqlite3.connect(self.file)) as db, db:
            db.execute("INSERT INTO links(rig,node) VALUES('rig-seven',7)")
        check = self.api["health"]
        def observe(*args):
            with closing(sqlite3.connect(self.file)) as db, db:
                db.execute("UPDATE links SET first_turn='one'")
            check(*args)
        with patch.dict(self.api, health=observe):
            self.run_ship(0)
        self.assertEqual(self.api["tip"](), self.new)

    def test_concurrent_publish_and_retry(self):
        publish = self.api["push"]
        def race(old, new):
            self.git("push", "origin", f"{self.mid}:refs/heads/main")
            publish(old, new)
        with patch.dict(self.api, push=race):
            self.assertIn("push unconfirmed", self.run_ship())
        self.assertEqual(self.api["tip"](), self.mid)
        self.assertEqual(self.d.selected(), self.new + "-build")
        self.d.stage = lambda: self.lab.prepare(self.new + "-again", "ok").name
        self.run_ship(0)
        self.assertEqual(self.api["tip"](), self.new)
        self.assertEqual(self.d.selection().previous, self.previous.name)
        self.lab.manage("rollback")
        self.lab.owner(self.previous)

    def test_lost_confirmation(self):
        tip = self.api["tip"]
        def interrupted():
            if tip() == self.new:
                raise TimeoutError()
            return tip()
        with patch.dict(self.api, tip=interrupted):
            self.assertIn("push unconfirmed", self.run_ship())
        self.assertIn("already verified", self.run_ship(0))

    def test_recent_delivery_blocks_but_uncertain_receipts_survive(self):
        with closing(sqlite3.connect(self.file)) as db, db:
            db.execute("""INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
                       VALUES('recent','rig-seven','{}','{}','{}',unixepoch(),'pending')""")
        self.assertIn("Delivery in progress", self.run_ship())
        self.assertEqual(self.d.selected(), self.previous.name)
        with closing(sqlite3.connect(self.file)) as db, db:
            db.execute("UPDATE attempt SET confirmed=1,diagnostic='Too many history pages'")
            db.execute("""INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
                       VALUES('old','rig-seven','{}','{}','{}',unixepoch()-60,'pending')""")
            db.row_factory = sqlite3.Row
            before = [dict(row, evidence="unknown") for row in db.execute("SELECT * FROM attempt ORDER BY id")]
        self.d.stage = lambda: self.lab.prepare(self.new + "-retry", "ok").name
        self.run_ship(0)
        with closing(sqlite3.connect(self.file)) as db:
            db.row_factory = sqlite3.Row
            self.assertEqual([dict(row) for row in db.execute("SELECT * FROM attempt ORDER BY id")], before)

    def test_migration_compares_the_original_columns(self):
        path = self.profile.parent / "trial.sqlite"
        version = self.d.schema(self.previous)
        for statement, allowed in (
            ("ALTER TABLE draft ADD COLUMN extra TEXT DEFAULT 'new'", True),
            ("UPDATE draft SET text='keep Me'", False),
            ("ALTER TABLE draft DROP COLUMN reply_to", False),
            ("ALTER TABLE draft RENAME COLUMN reply_to TO renamed", False),
            ("DELETE FROM draft", False),
            ("DROP TABLE draft", False),
        ):
            with self.subTest(statement=statement):
                with closing(sqlite3.connect(self.file)) as src, closing(sqlite3.connect(path)) as db:
                    src.backup(db)
                    original = self.api["inspect"](path, version)
                    db.execute(statement)
                    db.commit()
                for live in (False, True):
                    with self.subTest(live=live):
                        if allowed:
                            current = self.api["inspect"](path, version, original)
                            self.api["compare"](original, current, live=live)
                        else:
                            with self.assertRaisesRegex(self.api["Stop"], "draft"):
                                current = self.api["inspect"](path, version, original)
                                self.api["compare"](original, current, live=live)

    def test_migration_and_draft_loss(self):
        scratch = self.profile.parent / "rehearsal"
        scratch.mkdir()
        path = scratch / "pages.sqlite"
        path.write_bytes(test_activation.schema(15))
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript("""
                INSERT INTO pages(id,token,body) VALUES(1,'a','one'),(2,'b','two');
                INSERT INTO conversations(rig,cwd,account,root) VALUES('c','/work','test','/test');
                INSERT INTO team_mail(request,sender,created,words) VALUES('question',1,10,'Which route?');
                INSERT INTO draft(rig,text,reply_to) VALUES('c','keep','question');
                INSERT INTO links(rig,node) VALUES('c',1);
            """)
        baseline = self.api["inspect"](path, 15)
        version = self.d.schema(self.previous)
        migrated = self.api["migrate"](self.previous, path, version, baseline)
        self.api["compare"](baseline, migrated)
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("UPDATE pages SET body=CASE id WHEN 1 THEN 'two' ELSE 'one' END")
        with self.assertRaisesRegex(self.api["Stop"], "pages"):
            self.api["compare"](baseline, self.api["inspect"](path, version, baseline))
        with patch.dict(self.api, migrate=lambda *args: dict(baseline, draft=(0, b""))):
            self.assertIn("at private rehearsal", self.run_ship())
        self.assertEqual(self.api["tip"](), self.old)

    def test_preflight_and_failed_candidate_open(self):
        file = self.profile / ".draft-recovery.json"
        file.touch()
        self.assertIn("at preflight", self.run_ship())
        file.unlink()
        trial = self.d.trial

        def reject(tree, *args):
            if tree != self.previous:
                raise SystemExit(self.private)
            trial(tree, *args)
        self.d.trial = reject
        self.assertIn("at private rehearsal", self.run_ship())
        self.assertEqual(self.d.selected(), self.previous.name)

    def test_post_selection_error_and_refused_rollback(self):
        switch = self.d.switch_desktop

        def fail(*args):
            switch(*args)
            raise SystemExit(self.private)
        self.d.switch_desktop = fail
        with patch.object(runpy, "run_path", return_value={
            "switch_desktop": lambda *args: sys.exit("refused")
        }):
            result = self.run_ship()
        self.assertIn("rollback after activation", result)
        self.assertEqual(self.api["tip"](), self.old)
        self.assertEqual(self.d.selected(), self.new + "-build")

    def test_busy_backend_stops_health_rollback(self):
        kitchen = self.lab.boards() / "instances/Kitchen"
        lock = os.open(kitchen, os.O_DIRECTORY)
        self.addCleanup(os.close, lock)

        def fail(*args):
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            raise ValueError("Health check failed")

        with patch.dict(self.api, health=fail):
            result = self.run_ship()
        self.assertIn("rollback after installed checks", result)
        self.assertEqual(self.api["tip"](), self.old)
        self.assertEqual(self.d.selected(), self.new + "-build")
        self.assertEqual(len(list(self.d.ROOT.glob("backup-*.sqlite.apps"))), 1)

    def test_private_commit_message(self):
        self.git("commit", "--allow-empty", "-qm", self.private)
        with self.assertRaisesRegex(self.api["Stop"], "possible private"):
            self.api["scan"](self.file, self.old, self.api["local"]())

    def test_commit_message_scanned(self):
        self.git("commit", "--allow-empty", "-qm", "ghp_" + "z" * 35)
        with self.assertRaisesRegex(self.api["Stop"], "possible private"):
            self.api["scan"](self.file, self.old, self.api["local"]())
