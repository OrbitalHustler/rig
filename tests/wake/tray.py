"""Run the installed supervisor and Core on a private Linux session bus."""
import fcntl
import json
import os
from pathlib import Path
import select
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import unittest

import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

from list import BIN, frame, identity, prove, receive, request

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
        self.env = dict(HOME=str(root), PATH="/usr/bin", RIG_PROFILE_DIR=str(self.profile))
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
        (tree / "schema").write_text("6\n")
        subprocess.run([BIN / "rig-core", "bridge", self.db], input=b"", check=True, env=self.env, timeout=5)
        subprocess.run([self.deploy, "restore", "current"], check=True, env=self.env, timeout=5)
        self.args = ["--profile", self.profile]

    def line(self, child, stderr=False):
        pipe = child.stderr if stderr else child.stdout
        self.assertTrue(select.select([pipe], [], [], 12)[0])
        return pipe.readline().decode().strip()

    def start(self):
        child = self.process(self.deploy, "supervise", self.profile,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        ready = self.line(child)
        self.assertIn("ready current PID", ready)
        self.pid = int(ready.split()[-1])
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

    def editor(self, mode):
        # The bridge and Core verify each other's release-local executables.
        tree = self.profile.parent / ".local/opt/rig/releases/current"
        for directory in ("desktop", "target/desktop"):
            shutil.copytree(directory, tree / directory, dirs_exist_ok=True)
        return self.process("node", "tests/wake/tray-editor.mjs", tree / "desktop/main.cjs", mode,
                              stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE)

    def test_quit(self):
        # A write lease gates the real sweep at open(), after profile verification.
        mask = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGIO})
        self.addCleanup(signal.pthread_sigmask, signal.SIG_SETMASK, mask)
        gate = (self.profile / ".wait-gate.json").open("wb")
        fcntl.fcntl(gate, fcntl.F_SETLEASE, fcntl.F_WRLCK)
        try:
            supervisor = self.start()
        finally:
            self.addCleanup(gate.close)
        self.assertIsNotNone(signal.sigtimedwait({signal.SIGIO}, 5))
        # The initial attempt must fail before the watcher appears.
        self.assertIn("tray unavailable", self.line(supervisor, stderr=True))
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
        original = self.db.with_suffix(".original")
        self.db.rename(original)
        self.db.touch()
        self.click(key)
        self.assertIn("refused", self.item.Get(ITEM, "ToolTip")[3])
        original.replace(self.db)
        self.assert_owner()
        editor = self.editor("drain")
        self.assertEqual(self.line(editor), "ready")
        key = self.action("Retry Quit Rig Core")
        profile = dict(path=str(self.profile), directory=identity(self.profile),
                       database=identity(self.db))
        with socket.socket(socket.AF_UNIX) as peer, self.db.open("rb") as db:
            peer.settimeout(4)
            peer.connect("\0rig-read-%s-%s" % tuple(profile["directory"]))
            peer.sendall(frame(request(conversation_list_v1=profile)))
            self.assertEqual(receive(peer)["pid"], self.pid)
            self.click(key)
            prove(peer, db.fileno())
            self.assertEqual(json.loads(peer.makefile("rb").read())["owner"]["pid"], self.pid)
        self.click(self.action("Stopping Rig Core…", False))
        self.assertIn("Stopping", self.item.Get(ITEM, "ToolTip")[3])
        self.assertNotEqual(self.icons(), running)
        with socket.socket(socket.AF_UNIX) as client:
            with self.assertRaises(ConnectionRefusedError):
                client.connect("\0rig-wake-%s-%s" % tuple(profile["directory"]))
        duplicate = subprocess.run([BIN / "rig-core", "serve", *self.args], env=self.env,
                                   capture_output=True, timeout=5)
        self.assertEqual(duplicate.returncode, 1)
        self.assertIn(b"lock", duplicate.stdout)
        editor.stdin.write(b"continue")
        editor.stdin.flush()
        electron = int(self.line(editor))
        children = Path(f"/proc/{electron}/task/{electron}/children").read_text().split()
        program = self.profile.parent / ".local/opt/rig/releases/current/target/debug/rig-core"
        bridge, = [pid for pid in children if Path(f"/proc/{pid}/exe").resolve() == program
                   and Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")[1:] ==
                   [b"bridge", bytes(self.db), b""]]
        self.assertIsNone(supervisor.poll())
        self.bus.release_name(WATCHER)
        # During reload the supervisor drops its private control socket
        # before it waits for the draining child.
        handles = Path(f"/proc/{supervisor.pid}/fd")
        control, = [fd for fd in handles.iterdir() if fd.is_socket()]
        supervisor.send_signal(signal.SIGHUP)
        until(lambda: not control.is_socket())
        # One stalled exchange may finish. A queued client must not
        # reopen admission once the final job completes.
        with socket.socket(socket.AF_UNIX) as stalled, socket.socket(socket.AF_UNIX) as queued:
            address = "\0rig-read-%s-%s" % tuple(profile["directory"])
            stalled.settimeout(5)
            stalled.connect(address)
            stalled.sendall(frame(request(conversation_list_v1=profile)))
            self.assertEqual(receive(stalled)["pid"], self.pid)
            queued.connect(address)
            queued.sendall(frame(request(conversation_list_v1=profile)))
            editor.stdin.write(b"save")
            editor.stdin.flush()

            # The bridge pins the storage peer only during its greeting.
            def awaiting_greeting():
                for info in Path(f"/proc/{bridge}/fdinfo").iterdir():
                    try:
                        if f"Pid:\t{self.pid}" in info.read_text().splitlines():
                            return True
                    except FileNotFoundError:
                        pass

            until(awaiting_greeting)
            gate.close()
            Path(gate.name).unlink()
            self.assertEqual(supervisor.wait(timeout=6), 0)
            self.assertEqual(stalled.recv(1), b"")
            try:
                self.assertEqual(queued.recv(1), b"")
            except ConnectionResetError:
                pass
        self.assertEqual(editor.wait(timeout=20), 0)
        until(lambda: not self.bus.name_has_owner(first))
        self.assertFalse(self.watcher.items)

        self.bus.request_name(WATCHER)
        supervisor = self.start()
        with self.assertRaises(dbus.DBusException):
            self.click(key)
        self.registration()
        self.assertNotEqual(first, self.name)
        self.assert_owner()
        editor = self.editor("draft")
        self.assertEqual(self.line(editor), "draft")
        self.click(self.action("Quit Rig Core"), ignore_reply=True)
        self.assertEqual(supervisor.wait(timeout=6), 0)
        until(lambda: not self.bus.name_has_owner(self.name))
        editor.stdin.write(b"continue")
        editor.stdin.flush()
        self.assertEqual(editor.wait(timeout=20), 0)
        GLib.MainContext.default().iteration(False)
        self.assertFalse(self.watcher.items)
        with socket.socket(socket.AF_UNIX) as client:
            with self.assertRaises(ConnectionRefusedError):
                client.connect("\0rig-wake-%s-%s" % tuple(profile["directory"]))

    def test_open_cannot_reverse_a_later_quit(self):
        self.bus.request_name(WATCHER)
        supervisor = self.start()
        self.registration()
        editor = self.editor("open")
        self.assertEqual(self.line(editor), "ready")
        # Fail publication without stopping the verified owner.
        marker = self.profile / ".core-quit"
        rig = self.deploy.with_name("Rig")
        rig.symlink_to(self.deploy)
        marker.mkdir()
        self.click(self.action("Quit Rig Core"))
        self.assertIn("record quit", self.item.Get(ITEM, "ToolTip")[3])
        self.assert_owner()
        self.assertEqual(self.process(rig).wait(timeout=6), 0)
        marker.rmdir()
        # Missing status alone must never authorize a speculative session.
        missed = subprocess.run(["python3", "-I", "-c", """
import runpy, sys
g = runpy.run_path(sys.argv[1])["open_desktop"].__globals__
g["core_pid"] = lambda *args: None
g["open_desktop"]([])
""", self.deploy], env=self.env, capture_output=True, timeout=6)
        self.assertEqual(missed.returncode, 1)
        self.assertIn(b"profile busy", missed.stderr)
        self.assert_owner()
        # Hold the installed launcher between incumbent discovery and its
        # fresh health check. A second launch waits on startup serialization.
        script = """
import runpy, sys
g = runpy.run_path(sys.argv[1])["open_desktop"].__globals__
ready = g["ready"]
def delayed(*args):
    print("waiting", flush=True)
    sys.stdin.readline()
    ready(*args)
g["ready"] = delayed
g["open_desktop"]([])
"""
        launch = self.process("python3", "-I", "-c", script, self.deploy,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.assertEqual(self.line(launch), "waiting")
        second = self.process(rig)
        until(lambda: "lock" in Path(f"/proc/{second.pid}/wchan").read_text())
        self.click(self.action("Retry Quit Rig Core"), ignore_reply=True)
        self.assertEqual(supervisor.wait(timeout=6), 0)
        launch.stdin.write(b"go\n")
        launch.stdin.flush()
        self.assertEqual(launch.wait(timeout=8), 0)
        self.assertEqual(second.wait(timeout=8), 0)
        editor.stdin.write(b"save")
        editor.stdin.flush()
        self.assertEqual(self.line(editor), "offline")
        status = [BIN / "rig", "core", "status", *self.args]
        self.assertEqual(subprocess.run(status, env=self.env, capture_output=True, timeout=5).returncode, 1)
        # Bad quit metadata must not stall desktop access or authorize startup.
        marker.rename(self.profile / "saved-quit")
        os.mkfifo(marker)
        invalid = subprocess.run([rig], env=self.env, capture_output=True, timeout=6)
        self.assertEqual(invalid.returncode, 1)
        self.assertIn(b"quit generation", invalid.stderr)
        marker.unlink()
        (self.profile / "saved-quit").rename(marker)
        self.assertEqual(self.process(rig).wait(timeout=8), 0)
        self.pid = json.loads(subprocess.check_output(status, env=self.env, timeout=5))["pid"]
        self.registration()
        self.click(self.action("Quit Rig Core"), ignore_reply=True)
        until(lambda: not self.bus.name_has_owner(self.name))
        editor.stdin.write(b"close")
        editor.stdin.flush()
        self.assertEqual(editor.wait(timeout=10), 0)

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
        control, peer = socket.socketpair()
        with control, peer:
            control.settimeout(5)
            child = self.process(BIN / "rig-core", "supervised", *self.args, stdin=peer)
            peer.close()
            self.assertEqual(control.recv(1), b"1")
            control.sendall(b"G")
            self.pid = child.pid
            self.registration()
            self.assert_owner()
            child.kill()
            self.assertEqual(child.wait(timeout=5), -signal.SIGKILL)
            until(lambda: not self.bus.name_has_owner(self.name))
        supervisor = self.start()
        self.registration()
        self.click(self.action("Quit Rig Core"), ignore_reply=True)
        self.assertEqual(supervisor.wait(timeout=6), 0)
        self.assertEqual(other_pid(), unrelated.pid)

    def test_reload_and_profile_loss(self):
        self.bus.request_name(WATCHER)
        supervisor = self.start()
        self.registration()
        old = self.name
        supervisor.send_signal(signal.SIGHUP)
        self.pid = int(self.line(supervisor).split()[-1])
        self.registration()
        self.assertNotEqual(self.name, old)
        self.assertFalse(self.bus.name_has_owner(old))
        self.assert_owner()
        self.db.rename(self.profile / "old")
        self.db.touch()
        self.assertEqual(supervisor.wait(timeout=6), 1)
        until(lambda: not self.bus.name_has_owner(self.name))


if __name__ == "__main__":
    unittest.main()
