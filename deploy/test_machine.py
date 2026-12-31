"""Use real binaries, two fresh homes and an isolated stand-in for SSH and systemd."""

import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class Machine(unittest.TestCase):
    def test_add_update_and_refuse_another_profile(self):
        with tempfile.TemporaryDirectory(prefix="rig-host-") as tmp:
            home = Path(tmp)
            remote = home / "remote"
            remote.mkdir()
            server = remote / ".local/share/rig-server"
            bin_dir = home / "bin"
            bin_dir.mkdir()
            env = {"HOME": tmp, "PATH": f"{bin_dir}:/usr/bin"}

            def program(name, script):
                path = bin_dir / name
                path.write_text("#!/bin/sh\nset -eu\n" + script)
                path.chmod(0o700)

            program(
                "ssh",
                """
for command do :; done
export HOME="$HOME/remote"
exec /bin/sh -c "$command"
""",
            )
            program(
                "systemd-run",
                """
while [ "${1#--}" != "$1" ]; do shift; done
case "$1" in
  */rig-core)
    if test -f "$HOME/refuse"; then
      rm "$HOME/refuse"
      exit 1
    fi
    "$@" </dev/null >/dev/null 2>>"$HOME/core.log" &
    echo $! > "$HOME/pid"
    ;;
  *) exec "$@" ;;
esac
""",
            )
            program(
                "systemctl",
                """
case "$2" in
  daemon-reload|enable) test -f "$HOME/.config/systemd/user/rig-headless.service"; exit ;;
  start)
    root="$HOME/.local/share/rig-server"
    exec systemd-run "$root/current/target/debug/rig-core" serve --profile "$root/profile" --headless ;;
esac
test -f "$HOME/pid" || exit 3
pid=$(cat "$HOME/pid")
case "$2" in
  is-active) kill -0 "$pid" ;;
  stop)
    kill -TERM "$pid"
    for i in $(seq 1 300); do
        [ -e /proc/$pid/exe ] || break
        sleep .02
    done
    rm "$HOME/pid" ;;
  *) exit 2 ;;
esac
""",
            )

            def call(action, success=True):
                result = subprocess.run(
                    [ROOT / "target/debug/rig", "machine", action, "work"],
                    env=env,
                    check=False,
                    capture_output=True,
                    timeout=40,
                )
                if not success and os.getenv("RIG_TEST_VERBOSE"):
                    print(
                        result.stdout,
                        result.stderr,
                        (remote / "core.log").read_text()[-500:],
                    )
                self.assertEqual(result.returncode == 0, success, result.stderr[-1000:])
                return json.loads(result.stdout) if success else None

            try:
                receipt = call("add")
                self.assertTrue((remote / ".local/bin/rig").samefile(server / "current/target/debug/rig"))
                status = call("status")
                self.assertTrue(status["running"])
                self.assertEqual(status["architecture"], os.uname().machine)
                selected = ROOT / f"target/rig-server-linux-{os.uname().machine}.tar.gz"
                self.assertEqual(
                    status["installed"],
                    hashlib.sha256(selected.read_bytes()).hexdigest(),
                )
                self.assertEqual(status["installed"], status["desired"])
                pid = (remote / "pid").read_text()
                self.assertEqual(receipt, call("add"))
                self.assertEqual(pid, (remote / "pid").read_text())
                # A killed updater left its selection in place before confirming readiness.
                (server / "activating").write_text(
                    json.dumps(str((server / "current").resolve()))
                )
                self.assertTrue(call("status")["recoveryPending"])
                self.assertEqual(receipt, call("update"))
                self.assertFalse(call("status")["recoveryPending"])
                self.assertEqual(pid, (remote / "pid").read_text())
                # Point the selector at the same valid release under an older ID.
                previous = server / "older"
                shutil.copytree(
                    (server / "current").resolve(),
                    previous,
                    symlinks=True,
                    copy_function=os.link,
                )
                prior = os.getenv("RIG_PREVIOUS_SERVER")
                if prior:
                    subprocess.run(
                        [bin_dir / "systemctl", "--user", "stop"],
                        env={**env, "HOME": remote},
                        check=True,
                    )
                    previous = server / "prior"
                    previous.mkdir()
                    subprocess.run(["tar", "-xzf", prior, "-C", previous], check=True)
                    (previous / "target/debug/node").symlink_to(shutil.which("node"))
                    with sqlite3.connect(server / "profile/pages.sqlite") as db:
                        db.executescript(
                            "DROP TABLE document_events; DROP TABLE conversation_note; DROP TABLE page_receipt; PRAGMA user_version=25"
                        )
                (server / "current").unlink()
                (server / "current").symlink_to(previous)
                if prior:
                    subprocess.run(
                        [bin_dir / "systemctl", "--user", "start"],
                        env={**env, "HOME": remote},
                        check=True,
                    )
                (remote / "refuse").touch()
                call("update", False)
                self.assertEqual((server / "current").resolve(), previous)
                self.assertTrue((remote / "pid").exists())
                self.assertEqual(receipt, call("update"))
                self.assertNotEqual(pid, (remote / "pid").read_text())
                self.assertTrue((server / "previous.sqlite").is_file())
                if prior:
                    for name, version in [
                        ("previous.sqlite", 25),
                        ("profile/pages.sqlite", 27),
                    ]:
                        with sqlite3.connect(server / name) as db:
                            self.assertEqual(
                                db.execute("pragma user_version").fetchone(), (version,)
                            )
                            self.assertEqual(
                                db.execute("pragma integrity_check").fetchone(), ("ok",)
                            )
                (server / "profile/.control/relay-id").write_text("replacement")
                call("update", False)
            finally:
                if (remote / "pid").exists():
                    subprocess.run(
                        [bin_dir / "systemctl", "--user", "stop"],
                        env={**env, "HOME": remote},
                        check=True,
                    )


if __name__ == "__main__":
    unittest.main()
