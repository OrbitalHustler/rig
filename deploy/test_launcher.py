import shlex
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


class Launcher(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="rig home ")
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name)
        self.bin = self.home / ".local/bin"
        self.root = self.home / ".local/opt/rig"
        self.menu = self.home / "data/applications/dev.rig.Rig.desktop"
        self.env = {
            "HOME": str(self.home),
            "PATH": "/usr/bin",
            "XDG_DATA_HOME": str(self.home / "data"),
            "RIG_PROFILE_DIR": "profile with spaces",
        }
        source = Path(__file__).resolve().parent
        self.checkout = self.home / "checkout"
        self.installer = self.checkout / "deploy/install.py"
        self.installer.parent.mkdir(parents=True)
        (self.checkout / "desktop").mkdir()
        for item in ("deploy/install.py", "deploy/rig-deploy", "desktop/rig.png"):
            shutil.copy(source.parent / item, self.checkout / item)

    def call(self, *args, code=0):
        result = subprocess.run(
            args,
            check=False,
            cwd=self.home,
            env=self.env,
            timeout=5,
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, code, result)
        return result.stdout

    def manage(self, *args, **kwargs):
        return self.call(self.bin / "rig-deploy", *args, **kwargs)

    def build(self, name):
        folder = self.root / "releases" / name
        for item in (
            "desktop/main.cjs",
            "desktop/core.cjs",
            "desktop/preload.cjs",
            "desktop/profile.cjs",
            "desktop/rig.png",
            "target/desktop/index.html",
        ):
            path = folder / item
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name)
        for item in (
            "target/debug/rig",
            "target/debug/rig-pages",
            "node_modules/electron/dist/electron",
        ):
            path = folder / item
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("""#!/bin/sh
set -eu
printf '%s\\n' "$0" "$PWD" "$RIG_PROFILE_DIR" "$@"
if [ "${0##*/}" = electron ]; then
    "$HOME/.local/bin/rig-deploy" restore second >/dev/null
    cat "$1"
fi
exit 7
""")
            path.chmod(0o755)
        return folder

    def test_install(self):
        self.bin.mkdir(parents=True)
        conflict = self.bin / "rig"
        conflict.write_text("mine")
        self.call(self.installer, code=1)
        self.assertEqual(conflict.read_text(), "mine")
        self.assertFalse(self.menu.exists())
        conflict.unlink()
        self.call(self.installer)
        self.menu.unlink()
        self.call(self.installer)
        icon = next(
            line[5:]
            for line in self.menu.read_text().splitlines()
            if line.startswith("Icon=")
        )
        self.assertEqual(
            Path(icon).read_bytes(), (self.checkout / "desktop/rig.png").read_bytes()
        )
        if shutil.which("desktop-file-validate"):
            self.call("desktop-file-validate", self.menu)

    def test_switch(self):
        self.call(self.installer)
        shutil.rmtree(self.checkout)
        self.assertIn("Health unknown", self.manage("status", code=1))
        first = self.build("first")
        second = self.build("second")
        tool = (self.bin / "rig-deploy").stat()
        self.manage("restore", "first")
        entry = next(
            line[5:]
            for line in self.menu.read_text().splitlines()
            if line.startswith("Exec=")
        )
        self.assertEqual(shlex.split(entry), [str(self.bin / "Rig")])
        output = self.call(*shlex.split(entry), code=7)
        self.assertEqual(
            output.splitlines(),
            [
                str(first / "node_modules/electron/dist/electron"),
                str(self.home),
                "profile with spaces",
                str(first / "desktop/main.cjs"),
                "first",
            ],
        )
        self.assertIn("Active: second", self.manage("status"))
        for name in ("rig", "rig-pages"):
            for command, version in [
                (self.bin / name, second),
                (first / "target/debug" / name, first),
            ]:
                self.assertEqual(
                    self.call(command, "a b", "*", code=7).splitlines(),
                    [
                        str(version / "target/debug" / name),
                        str(self.home),
                        "profile with spaces",
                        "a b",
                        "*",
                    ],
                )
        self.assertEqual(tool.st_ino, (self.bin / "rig-deploy").stat().st_ino)

    def test_selection_snapshot(self):
        self.call(self.installer)
        first = self.build("A")
        self.build("AB")
        self.manage("restore", "A")
        active = self.root / "active"
        with active.open("rb") as old:
            self.manage("restore", "AB")
            self.assertEqual(old.read(), b"A\n")
        self.assertEqual(active.read_bytes(), b"AB\n")
        active.write_bytes(b"A")
        self.manage("status", code=1)
        self.call(self.bin / "rig", code=1)
        self.manage("restore", "A")

        # Switch immediately after reading the ID, before constructing either path.
        self.build("second")
        hook = """
import runpy, subprocess, sys
from pathlib import Path
sys.argv.pop(0)
main = runpy.run_path(sys.argv[0])["main"]
read = main.__globals__["selected"]
def switch():
    name = read()
    subprocess.check_call([Path(sys.argv[0]).with_name("rig-deploy"), "restore", "second"])
    return name
main.__globals__["selected"] = switch
main()
"""
        output = self.call(
            "/usr/bin/python3", "-I", "-c", hook, self.bin / "Rig", code=7
        )
        self.assertIn(
            str(first / "node_modules/electron/dist/electron"), output.splitlines()
        )
        self.assertIn(str(first / "desktop/main.cjs"), output.splitlines())

    def test_recover(self):
        self.call(self.installer)
        self.build("good")
        bad = self.build("bad")
        self.manage("restore", "bad")
        cli = bad / "target/debug/rig"
        cli.write_text("broken")
        self.call(self.bin / "rig", code=1)
        self.assertIn("Health unknown", self.manage("status"))
        self.manage("restore", "good")
        self.call(self.bin / "rig", code=7)
        cli.chmod(0o644)
        self.manage("restore", "bad", code=1)
        cli.unlink()
        self.manage("restore", "bad", code=1)
        cli.symlink_to(self.root / "releases/good/target/debug/rig")
        for name in ("bad", "../releases/good", ".", "good\n"):
            self.manage("restore", name, code=1)
            self.assertIn("Active: good", self.manage("status"))
        (self.root / "active").write_text("bad\n")
        self.assertIn("Active: bad", self.manage("status", code=1))
        self.call(self.bin / "rig-pages", code=1)
        self.manage("restore", "good")


if __name__ == "__main__":
    unittest.main()
