"""Exercise a real CLI mutation across an installed release change."""

import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
import uuid

BIN = Path(__file__).resolve().parents[1] / "target/debug"


class Upgrade(unittest.TestCase):
    def test_handoff(self):
        for server in (False, True):
            with self.subTest(server=server), tempfile.TemporaryDirectory() as tmp:
                self.handoff(Path(tmp), server)

    def handoff(self, home, server):
        env = {"HOME": str(home)}
        profile = home / "profile"
        profile.mkdir()
        root = home / (
            ".local/share/rig-server" if server else ".local/opt/rig/releases"
        )
        old = root / "before/target/debug"
        new = root / "after/target/debug"
        for path in (old, new):
            path.mkdir(parents=True)
            for name in ("rig", "rig-core"):
                shutil.copyfile(BIN / name, path / name)
                (path / name).chmod(0o700)

        def select(name):
            if server:
                (root / "current").unlink(missing_ok=True)
                (root / "current").symlink_to(root / name)
            else:
                (root.parent / "active").write_text(json.dumps({"active": name}) + "\n")

        select("before")
        args = ["--profile", profile]
        request = str(uuid.uuid4())
        gate = (
            os.open(root, os.O_DIRECTORY)
            if server
            else os.open(root.parent / ".handoff", os.O_CREAT | os.O_RDONLY, 0o600)
        )
        try:
            fcntl.flock(gate, fcntl.LOCK_EX)
            writer = subprocess.Popen(
                [
                    old / "rig",
                    "page",
                    "create",
                    "--request-id",
                    request,
                    *args,
                    "--title",
                    "Single",
                    "--reason",
                    "test",
                ],
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            self.addCleanup(writer.kill)
            writer.stdin.write(b"Preserved stdin")
            writer.stdin.close()
            writer.stdin = None
            with self.assertRaises(subprocess.TimeoutExpired):
                writer.wait(timeout=0.45)
            select("after")
            core = subprocess.Popen(
                [new / "rig-core", "serve", *args, "--trial"], env=env
            )
            self.addCleanup(self.stop, core)
            for _ in range(100):
                if (
                    subprocess.run(
                        [new / "rig", "core", "status", *args],
                        env=env,
                        capture_output=True,
                        timeout=2,
                    ).returncode
                    == 0
                ):
                    break
                time.sleep(0.02)
            else:
                self.fail("Core failed to start")
        finally:
            os.close(gate)
        stdout, stderr = writer.communicate(timeout=6)
        self.assertEqual(writer.returncode, 0, (stdout, stderr))
        replay = subprocess.run(
            writer.args,
            env=env,
            input=b"Preserved stdin",
            capture_output=True,
            timeout=6,
        )
        self.assertEqual(replay.stdout, stdout)
        changed = subprocess.run(
            writer.args,
            env=env,
            input=b"Different input",
            capture_output=True,
            timeout=6,
        )
        self.assertEqual(changed.returncode, 1)
        self.assertEqual(json.loads(changed.stdout)["outcome"], "rejected")
        read = subprocess.check_output(
            [new / "rig", "page", "read", "1", *args], env=env
        )
        self.assertIn(b"Preserved stdin", read)
        tree = subprocess.check_output([new / "rig", "page", "tree", *args], env=env)
        self.assertEqual(tree.count(b"Single"), 1)
        self.stop(core)

    @staticmethod
    def stop(proc):
        proc.terminate()
        proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
