"""Run the installed Core on a private Linux session bus."""
import fcntl
import json
import os
from pathlib import Path
import select
import shutil
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time
import unittest

import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

from list import BIN, frame, identity, receive, request

WATCHER = "org.kde.StatusNotifierWatcher"
ITEM = "org.kde.StatusNotifierItem"


def until(check):
    deadline = time.monotonic() + 6
    context = GLib.MainContext.default()
    while time.monotonic() < deadline:
        context.iteration(False)
        if check():
            return
        time.sleep(0.01)
    raise AssertionError(f"Timed out at {check.__code__.co_firstlineno}")


class Watcher(dbus.service.Object):
    def __init__(self, bus):
        super().__init__(bus, "/StatusNotifierWatcher")
        self.items = []
        self.confirmed = False

    @dbus.service.method(dbus.PROPERTIES_IFACE, in_signature="ss", out_signature="v")
    def Get(self, interface, prop):
        self.confirmed = True
        return interface == WATCHER and prop == "IsStatusNotifierHostRegistered"

    @dbus.service.method(WATCHER, in_signature="s", out_signature="")
    def RegisterStatusNotifierItem(self, name):
        self.items.append(str(name))


class Tray(unittest.TestCase):
    def process(self, *args, **options):
        child = subprocess.Popen(args, env=self.env, **options)

        def cleanup():
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=6)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
                    raise
            if child.stdout:
                child.stdout.close()
            if child.stderr:
                child.stderr.close()
            if child.stdin:
                child.stdin.close()

        self.addCleanup(cleanup)
        return child

    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        root = Path(home.name).resolve()
        self.profile = root / "profile"
        self.profile.mkdir()
        self.db = self.profile / "pages.sqlite"
        self.env = dict(HOME=str(root), PATH="/usr/bin", RIG_PROFILE_DIR=str(self.profile),
                        XDG_RUNTIME_DIR=str(root))
        # No system service directories or desktop portal activation.
        config = root / "bus.conf"
        config.write_text("""<busconfig>
          <type>session</type><listen>unix:tmpdir=/tmp</listen>
          <policy context="default">
            <allow user="*"/><allow own="*"/><allow send_destination="*"/>
            <allow receive_sender="*"/>
          </policy>
        </busconfig>""")
        bus = self.process("dbus-daemon", f"--config-file={config}", "--nofork",
                           "--print-address=1", f"--address=unix:path={root}/bus",
                           stdout=subprocess.PIPE)
        address = self.line(bus)
        self.assertTrue(address.startswith(f"unix:path={root}/bus,"))
        self.env["DBUS_SESSION_BUS_ADDRESS"] = address
        self.bus = dbus.bus.BusConnection(address, mainloop=DBusGMainLoop())
        self.addCleanup(self.bus.close)
        self.watcher = Watcher(self.bus)
        self.addCleanup(self.watcher.remove_from_connection)
        self.deploy = root / ".local/bin/rig-deploy"
        self.deploy.parent.mkdir(parents=True)
        shutil.copy("deploy/rig-deploy", self.deploy)
        tree = root / ".local/opt/rig/releases/current"
        for file in ("desktop/main.cjs", "desktop/core.cjs", "desktop/preload.cjs",
                     "desktop/profile.cjs", "desktop/rig.png", "target/desktop/index.html",
                     "node_modules/electron/dist/electron"):
            path = tree / file
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch(mode=0o700)
        (tree / "target/debug").mkdir()
        for program in ("rig", "rig-core"):
            shutil.copy(BIN / program, tree / "target/debug" / program)
        shutil.copy(self.deploy, tree / "launcher")
        self.db.touch(mode=0o600)
        subprocess.run([self.deploy, "restore", "current"], check=True, env=self.env, timeout=5)
        self.args = ["--profile", self.profile]
        self.tree = tree
        self.env["DBUS_SYSTEM_BUS_ADDRESS"] = "unix:path=/nonexistent"

    def line(self, child, stderr=False):
        pipe = child.stderr if stderr else child.stdout
        self.assertTrue(select.select([pipe], [], [], 12)[0])
        return pipe.readline().decode().strip()

    def start(self):
        marker = self.profile / ".core-quit"
        generation = marker.read_text() if marker.exists() else ""
        log = self.profile / "logs/core.log"
        offset = log.stat().st_size if log.exists() else 0
        child = self.process(self.tree / "target/debug/rig-core", "serve", *self.args,
                             "--session", generation, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.pid = child.pid
        until(lambda: log.exists() and '"event":"ready"' in log.read_text()[offset:])
        self.assert_owner()
        return child

    def assert_owner(self):
        status = subprocess.check_output([BIN / "rig", "core", "status", *self.args],
                                         env=self.env, timeout=5)
        self.assertEqual(json.loads(status)["pid"], self.pid)

    def registration(self, initial=True):
        until(lambda: self.watcher.items)
        name, = self.watcher.items
        self.watcher.items.clear()
        # Finish the host property query before simulating a watcher restart.
        if initial:
            until(lambda: self.watcher.confirmed)
        self.watcher.confirmed = False
        self.assertTrue(name.startswith(":"))
        daemon = self.bus.get_object("org.freedesktop.DBus", "/org/freedesktop/DBus")
        self.assertEqual(daemon.GetConnectionUnixProcessID(name), self.pid)
        self.name = name
        self.item = dbus.Interface(self.bus.get_object(name, "/StatusNotifierItem"),
                                   dbus.PROPERTIES_IFACE)
        self.assertEqual(self.item.Get(ITEM, "Title"), "Rig Core")
        self.assertTrue(self.item.Get(ITEM, "ItemIsMenu"))
        path = self.item.Get(ITEM, "Menu")
        self.menu = dbus.Interface(self.bus.get_object(name, path), "com.canonical.dbusmenu")

    def action(self, label, enabled=True):
        self.menu.AboutToShow(0)
        _, root = self.menu.GetLayout(0, -1, [])
        (key, properties, children), = root[2]
        self.assertFalse(children)
        self.assertEqual(properties["label"], label)
        self.assertEqual(properties.get("enabled", True), enabled)
        return key

    def click(self, key, *, ignore_reply=False):
        self.menu.Event(key, "clicked", dbus.Int32(0, variant_level=1), 0,
                        ignore_reply=ignore_reply, timeout=3)

    def icons(self):
        icons = self.item.Get(ITEM, "IconPixmap", byte_arrays=True)
        self.assertEqual([w for w, _, _ in icons], [16, 22, 24, 32, 48, 64])
        for w, h, data in icons:
            self.assertEqual(w, h)
            self.assertEqual(len(data), 4 * w * h)
            self.assertEqual(data[0], 0)
            self.assertIn(255, data[::4])
        return icons

    def stage_editor(self):
        # Run the window from the same release as its Core.
        for directory in ("desktop", "target/desktop", "node_modules/electron/dist"):
            shutil.copytree(directory, self.tree / directory, dirs_exist_ok=True)

    def editor(self, mode):
        return self.process("node", "tests/wake/tray-editor.mjs", self.tree / "desktop/main.cjs", mode,
                              stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE)

    def test_quit(self):
        # Keep one real journal job in flight until the window drains.
        seed = self.start()
        seed.terminate()
        self.assertEqual(seed.wait(timeout=5), 0)
        with sqlite3.connect(self.db) as db:
            db.executescript("""
                INSERT INTO conversations(rig,cwd,account,root,session,provider)
                    VALUES('task','nodes/42','Local','/fixture','thread','codex');
                INSERT INTO journal_auto(rig,binding,version,enabled) VALUES('task','binding','v',1);
            """)
        db.close()
        self.stage_editor()
        (self.tree / "desktop/journal-review.cjs").write_text("""
            require('node:fs').readFileSync(process.argv[2] + '/test-gate')
            console.log(JSON.stringify({outcome: 'quiet'}))
        """)
        mask = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGIO})
        self.addCleanup(signal.pthread_sigmask, signal.SIG_SETMASK, mask)
        gate = (self.profile / "test-gate").open("wb")
        fcntl.fcntl(gate, fcntl.F_SETLEASE, fcntl.F_WRLCK)
        try:
            core = self.start()
        finally:
            self.addCleanup(gate.close)
        self.assertIsNotNone(signal.sigtimedwait({signal.SIGIO}, 5))
        # The initial attempt must fail before the watcher appears.
        self.assertIn("tray unavailable", self.line(core, stderr=True))
        self.bus.request_name(WATCHER)
        self.registration()
        first = self.name
        self.bus.release_name(WATCHER)
        self.assert_owner()
        self.bus.request_name(WATCHER)
        self.registration(initial=False)
        self.assertEqual(first, self.name)
        running = self.icons()
        key = self.action("Quit Rig Core")
        self.assert_owner()
        editor = self.editor("open")
        self.assertEqual(self.line(editor), "ready")
        profile = dict(path=str(self.profile), directory=identity(self.profile),
                       database=identity(self.db))
        self.click(key)
        until(lambda: (self.profile / ".core-quit").exists())
        self.assertEqual(editor.wait(timeout=6), 0)
        self.click(self.action("Stopping Rig Core…", False))
        self.assertIn("Stopping", self.item.Get(ITEM, "ToolTip")[3])
        self.assertNotEqual(self.icons(), running)
        duplicate = subprocess.run([BIN / "rig-core", "serve", *self.args], env=self.env,
                                   capture_output=True, timeout=5)
        self.assertEqual(duplicate.returncode, 1)
        self.assertIn(b"lock", duplicate.stdout)
        self.assertIsNone(core.poll())
        self.bus.release_name(WATCHER)
        # One stalled reader must not delay another. Both must leave
        # when the last job completes.
        with socket.socket(socket.AF_UNIX) as stalled, socket.socket(socket.AF_UNIX) as queued:
            address = "\0rig-read-%s-%s" % tuple(profile["directory"])
            stalled.settimeout(5)
            stalled.connect(address)
            stalled.sendall(frame(request(conversation_list_v1=profile)))
            self.assertEqual(receive(stalled)["pid"], self.pid)
            queued.connect(address)
            queued.sendall(frame(request(conversation_list_v1=profile)))
            queued.settimeout(5)
            self.assertEqual(receive(queued)["pid"], self.pid)
            gate.close()
            self.assertEqual(core.wait(timeout=6), 0)
            self.assertEqual(stalled.recv(1), b"")
            self.assertEqual(queued.recv(1), b"")
            with socket.socket(socket.AF_UNIX) as later, self.assertRaises(ConnectionRefusedError):
                later.connect(address)
        until(lambda: not self.bus.name_has_owner(first))
        self.assertFalse(self.watcher.items)

        self.bus.request_name(WATCHER)
        core = self.start()
        with self.assertRaises(dbus.DBusException):
            self.click(key)
        self.registration()
        self.assertNotEqual(first, self.name)
        self.assert_owner()
        editor = self.editor("draft")
        self.assertEqual(self.line(editor), "draft")
        self.click(self.action("Quit Rig Core"))
        until(lambda: "Check the editor" in self.item.Get(ITEM, "ToolTip")[3])
        self.assert_owner()
        editor.stdin.write(b"continue")
        editor.stdin.flush()
        self.assertEqual(editor.wait(timeout=20), 0)
        self.assert_owner()
        self.click(self.action("Retry Quit Rig Core"), ignore_reply=True)
        self.assertEqual(core.wait(timeout=6), 0)

    def test_failed_quit_publication_leaves_owner_available(self):
        self.bus.request_name(WATCHER)
        core = self.start()
        self.registration()
        self.profile.chmod(0o500)
        try:
            self.click(self.action("Quit Rig Core"))
            until(lambda: "Check the editor" in self.item.Get(ITEM, "ToolTip")[3])
            self.assertFalse((self.profile / ".core-quit").exists())
            self.assert_owner()
        finally:
            self.profile.chmod(0o700)
        self.click(self.action("Retry Quit Rig Core"), ignore_reply=True)
        self.assertEqual(core.wait(timeout=6), 0)

    def test_open_cannot_reverse_a_later_quit(self):
        self.bus.request_name(WATCHER)
        core = self.start()
        self.registration()
        # Gate the editor close under the inherited installation lock.
        launcher = self.tree / "launcher"
        launcher.write_text(launcher.read_text().replace(
            "        close_desktop(profile, tree.name)",
            """        (profile / 'closing').touch()
        while not (profile / 'resume').exists():
            time.sleep(.02)
        close_desktop(profile, tree.name)"""))
        self.click(self.action("Quit Rig Core"))
        until(lambda: (self.profile / "closing").exists())
        self.assert_owner()
        self.click(self.action("Stopping Rig Core…", False))
        rig = self.deploy.with_name("Rig")
        rig.symlink_to(self.deploy)
        launch = self.process(rig)
        until(lambda: "lock" in Path(f"/proc/{launch.pid}/wchan").read_text())
        (self.profile / "resume").touch()
        self.assertEqual(core.wait(timeout=6), 0)
        self.assertEqual(launch.wait(timeout=6), 0)
        self.assertFalse((self.profile / "logs/launcher.log").exists())
        # A queued automatic retry from before Quit must decline admission.
        stale = self.process(self.tree / "target/debug/rig-core", "serve", *self.args,
                             "--session", "", stdout=subprocess.PIPE)
        self.assertEqual(stale.wait(timeout=5), 0)
        self.assertEqual(len((self.profile / "logs/core.log").read_text().splitlines()), 3)

    def test_abrupt_exit_and_unrelated_owner(self):
        self.bus.request_name(WATCHER)
        other = self.profile.parent / "other"
        other.mkdir()
        shutil.copy(self.db, other / "pages.sqlite")
        # Direct foreground runs never advertise a second menu.
        unrelated = self.process(BIN / "rig-core", "serve", "--profile", other,
                                 stdout=subprocess.DEVNULL)

        def other_pid():
            result = subprocess.run([BIN / "rig", "core", "status", "--profile", other],
                                    capture_output=True, env=self.env, timeout=5)
            if result.returncode == 0:
                return json.loads(result.stdout)["pid"]

        until(lambda: other_pid() == unrelated.pid)
        child = self.start()
        self.registration()
        self.action("Quit Rig Core")
        child.kill()
        self.assertEqual(child.wait(timeout=5), -signal.SIGKILL)
        until(lambda: not self.bus.name_has_owner(self.name))
        log = self.profile / "logs/core.log"
        with log.open("a") as stream:
            stream.write('{"partial":')
        core = self.start()
        self.assertEqual(json.loads(log.read_text().splitlines()[-2])["event"], "start")
        self.registration()
        self.click(self.action("Quit Rig Core"), ignore_reply=True)
        self.assertEqual(core.wait(timeout=6), 0)
        self.assertEqual(other_pid(), unrelated.pid)

    def test_late_editor_serializes_quit(self):
        self.bus.request_name(WATCHER)
        core = self.start()
        self.registration()
        self.stage_editor()
        # Pause real Electron just before the singleton. Kill the installed
        # launcher, then ask the tray to quit while the editor is still gated.
        main = self.tree / "desktop/main.cjs"
        anchor = 'app.setPath("userData", directory);'
        source = main.read_text()
        self.assertEqual(source.count(anchor), 1)
        main.write_text(source.replace(anchor, anchor + """
fs.writeFileSync(join(directory, "paused"), String(process.pid));
while (!fs.existsSync(join(directory, "resume")))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
"""))
        rig = self.deploy.with_name("Rig")
        rig.symlink_to(self.deploy)
        launcher = self.process(rig, "--ozone-platform=headless", "--disable-gpu")
        paused = self.profile / "paused"
        until(lambda: paused.exists() and paused.read_text())
        pid = int(paused.read_text())
        peer = os.pidfd_open(pid)
        try:
            launcher.kill()
            launcher.wait(timeout=5)
            self.click(self.action("Quit Rig Core"))
            self.action("Stopping Rig Core…", False)
            lock = os.open(self.tree.parents[1], os.O_DIRECTORY)
            try:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(lock)
            (self.profile / "resume").touch()
            self.assertEqual(core.wait(timeout=12), 0)
            self.assertTrue(select.select([peer], [], [], 1)[0])
            self.assertTrue((self.profile / ".core-quit").exists())
        finally:
            if not select.select([peer], [], [], 0)[0]:
                signal.pidfd_send_signal(peer, signal.SIGKILL)
            os.close(peer)

    def test_deployment_wins(self):
        self.bus.request_name(WATCHER)
        core = self.start()
        self.registration()
        fd = os.open(self.tree.parents[1], os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.click(self.action("Quit Rig Core"))
            self.action("Stopping Rig Core…", False)
            self.assert_owner()
            core.terminate()
            self.assertEqual(core.wait(timeout=5), 0)
            self.assertFalse((self.profile / ".core-quit").exists())
        finally:
            os.close(fd)


if __name__ == "__main__":
    unittest.main()
