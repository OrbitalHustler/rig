import hashlib
import json
import runpy
import shlex
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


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

    def call(self, *args, code=0, input=None):
        result = subprocess.run(
            args,
            check=False,
            cwd=self.home,
            env=self.env,
            input=input,
            timeout=15,
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, code, result)
        return result.stdout

    def manage(self, *args, **kwargs):
        return self.call(self.bin / "rig-deploy", *args, **kwargs)

    def build(self, name):
        folder = self.root / "releases" / name
        folder.mkdir(parents=True)
        shutil.copy(self.bin / "rig-deploy", folder / "launcher")
        for item in (
            "desktop/main.cjs",
            "desktop/admission.cjs",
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
            "target/debug/rig-core",
            "node_modules/electron/dist/electron",
        ):
            path = folder / item
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("""#!/bin/sh
set -eu
printf '%s\\n' "$0" "$PWD" "$RIG_PROFILE_DIR" "$@"
if [ "${0##*/}" = electron ]; then
    if "$HOME/.local/bin/rig-deploy" restore second >/dev/null; then exit 9; fi
    printf '%s\\n' "$0" "$PWD" "$RIG_PROFILE_DIR" "$1" > "$HOME/opened"
    cat "$1" >> "$HOME/opened"
fi
exit 7
""")
            path.chmod(0o755)
        return folder

    def test_offline_npm_cache(self):
        self.call(self.installer)
        npm = self.bin / "npm"
        npm.write_text("""#!/bin/sh
set -eu
if test "$1" = config; then
    echo "$NPM_CONFIG_USERCONFIG/cache"
    exit
fi
test "$1" = ci
test -z "${NPM_CONFIG_USERCONFIG-}"
echo "${npm_config_cache-${NPM_CONFIG_CACHE-}}"
exit 42
""")
        npm.chmod(0o755)
        self.env.update(PATH=f"{self.bin}:/usr/bin", NPM_CONFIG_USERCONFIG="/custom")
        script = """
import runpy, subprocess, sys
from pathlib import Path
try:
    runpy.run_path(sys.argv[1])["build"](Path.cwd(), None)
except subprocess.CalledProcessError as error:
    sys.exit(error.returncode)
"""
        for key in (None, "NPM_CONFIG_CACHE", "npm_config_cache"):
            if key:
                self.env[key] = "/explicit"
            output = self.call("/usr/bin/python3", "-I", "-c", script,
                               self.bin / "rig-deploy", code=42)
            self.assertEqual(output.strip(), "/explicit" if key else "/custom/cache")
            self.env.pop(key, None)

    def test_packaged_desktop(self):
        self.call(self.installer)
        tool = self.bin / "rig-deploy"
        before = tool.read_bytes()
        dispatcher = runpy.run_path(str(tool))
        source = self.build("source")
        (source / "deploy").mkdir()
        shutil.copy(tool, source / "deploy/rig-deploy")
        desktop = source / "desktop"
        (desktop / "sidebar").mkdir()
        for name in dispatcher["SIDEBAR"]:
            (desktop / "sidebar" / name).touch()
        (desktop / "main.cjs").write_text(
            'if (process.argv[2]) console.log(require("./journal.cjs"))'
        )
        (desktop / "reader-prompts.json").write_text("{}")
        (desktop / "journal.cjs").write_text('module.exports = require("./journal-keeper.cjs")')
        (desktop / "journal-keeper.cjs").write_text('module.exports = require("./future.cjs")')
        (desktop / "future.cjs").write_text('module.exports = "loaded"')
        for name in ("window.cjs", "diagnostics.cjs"):
            (desktop / name).touch()
        excluded = ("fixture-ccam.cjs", "journal.test.cjs", "test-helper.cjs",
                    "journal.spec.cjs", "vite.config.cjs", "config.cjs", "secret.json")
        for name in excluded:
            (desktop / name).touch()

        for arch in ("x86_64", "aarch64"):
            (source / f"target/rig-server-linux-{arch}.tar.gz").write_text(arch)

        # Supply the offline inputs and stand in for the external build commands.
        archive = self.home / "electron/cache/electron-v1-linux-x64.zip"
        archive.parent.mkdir(parents=True)
        archive.touch()
        package = source / "node_modules/electron"
        (package / "package.json").write_text('{"version":"1"}')
        (package / "checksums.json").write_text(json.dumps({
            archive.name: hashlib.sha256(b"").hexdigest()
        }))
        env = dict(self.env, XDG_CACHE_HOME=str(self.home), npm_config_cache=str(self.home))

        def assemble(tree):
            with patch.dict("os.environ", env, clear=True), patch("subprocess.run"):
                # The installed-session test exercises the complete npm runtime.
                with patch.dict(dispatcher["build"].__globals__, package_apps=lambda *_: None):
                    dispatcher["build"](source, tree)
            electron = dispatcher["PROGRAMS"]["Rig"]
            shutil.copy(source / electron, tree / electron)
            dispatcher["validate_tree"](tree)

        tree = self.home / "release"
        assemble(tree)
        for arch in ("x86_64", "aarch64"):
            self.assertEqual((tree / f"target/rig-server-linux-{arch}.tar.gz").read_text(), arch)
        for name in ("admission.cjs", "window.cjs", "diagnostics.cjs"):
            self.assertTrue((tree / "desktop" / name).is_file())
        self.assertEqual((tree / "launcher").read_bytes(), before)
        self.assertFalse((tree / "target/debug/rig-pages").exists())
        core = tree / "target/debug/rig-core"
        self.assertEqual(core.read_bytes(), (source / "target/debug/rig-core").read_bytes())
        core.chmod(0o600)
        with self.assertRaisesRegex(SystemExit, "rig-core"):
            dispatcher["validate_tree"](tree)
        for name in excluded:
            self.assertFalse((tree / "desktop" / name).exists(), name)
        (desktop / "future.cjs").unlink()
        (desktop / "future.cjs").symlink_to("core.cjs")
        with self.subTest("linked module"), self.assertRaisesRegex(SystemExit, "future.cjs"):
            assemble(self.home / "linked")
        shutil.rmtree(source)
        main = tree / "desktop/main.cjs"
        self.assertEqual(self.call("node", main), "")
        self.assertEqual(self.call("node", main, "journal"), "loaded\n")
        self.assertEqual(tool.read_bytes(), before)

    def test_stage(self):
        self.call(self.installer)
        tool = self.bin / "rig-deploy"
        before = tool.read_bytes()
        old = self.build("old")
        self.build("other")
        self.manage("restore", "old")
        active = self.root / "active"
        releases = old.parent
        self.call("git", "init", "-b", "work")
        self.manage("stage", code=1)
        marker = self.home / "marker"

        def commit(value):
            marker.write_text(value)
            self.call("git", "add", "marker")
            self.call("git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
                      "commit", "-m", value)
            return self.call("git", "rev-parse", "HEAD").strip()

        sha = commit("main")
        self.call("git", "branch", "main")
        commit("branch")
        marker.write_text("dirty")
        self.call("git", "replace", sha, "HEAD")
        # Move main immediately after lookup. Substitute only the expensive
        # product build and Electron, retaining the real publication protocol.
        hook = """
import runpy, shutil, subprocess, sys, uuid
from pathlib import Path
tool, mode = sys.argv[1:]
stage = runpy.run_path(tool)["deploy"]
g = stage.__globals__
uuid.uuid4 = lambda: uuid.UUID(int=0)
read = subprocess.check_output
def git(*args, **kwargs):
    result = read(*args, **kwargs)
    if "refs/heads/main" in args[0]:
        subprocess.check_call(["git", "branch", "-f", "main", "HEAD"])
    return result
subprocess.check_output = git
def build(source, tree):
    assert (source / "marker").read_text() == "main"
    assert not (source / ".local").exists()
    assert not tree.exists()
    for command in (["stage"], ["restore", "other"]):
        assert subprocess.run([tool, *command]).returncode == 1
    shutil.copytree(g["RELEASES"] / "old", tree)
    shutil.copy(source / "marker", tree / "desktop/main.cjs")
    if mode == "broken":
        (tree / "target/debug/rig").unlink()
    if mode == "missing-core":
        (tree / "target/debug/rig-core").unlink()
    if mode == "linked":
        (tree / "target/desktop/asset").symlink_to(source / "marker")
def probe(source, tree):
    assert (tree / "desktop/main.cjs").read_text() == "main"
    if mode == "veto":
        sys.exit("Probe failed")
if mode == "sync-failure":
    def fail(fd):
        raise OSError("release sync failed")
    g["os"].fsync = fail
g.update(build=build, preflight=probe)
stage(["stage"])
"""
        name = sha + "-" + "0" * 32
        destination = releases / name

        def attempt(mode, code=1):
            self.call("git", "branch", "-f", "main", sha)
            output = self.call("/usr/bin/python3", "-I", "-c", hook, tool, mode, code=code)
            self.assertIn(sha, output)
            self.assertEqual(active.read_bytes(), b"old\n")
            self.assertEqual(tool.read_bytes(), before)
            self.assertEqual(marker.read_text(), "dirty")
            self.assertEqual((old / "desktop/main.cjs").read_text(), "old")
            return output

        for failure in ("broken", "missing-core", "linked", "veto", "sync-failure"):
            attempt(failure)
            self.assertFalse(destination.exists())
        destination.mkdir()
        attempt("collision")
        self.assertEqual(list(destination.iterdir()), [])
        destination.rmdir()
        self.assertIn("Staged " + name, attempt("pass", 0))
        self.assertEqual((destination / "desktop/main.cjs").read_text(), "main")
        attempt("retry")
        self.assertIn("Active: old", self.manage("status"))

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
        self.env["RIG_PROFILE_DIR"] = str(self.home / "profile with spaces")
        second = self.build("second")
        tool = (self.bin / "rig-deploy").stat()
        self.manage("restore", "first")
        entry = next(
            line[5:]
            for line in self.menu.read_text().splitlines()
            if line.startswith("Exec=")
        )
        self.assertEqual(shlex.split(entry), [str(self.bin / "Rig")])
        self.call(*shlex.split(entry), code=1)
        # A failed service start can return before the editor finishes.
        # This fixture holds the inherited startup lock until it exits.
        with runpy.run_path(str(self.bin / "rig-deploy"))["startup_lock"](wait=True):
            output = (self.home / "opened").read_text()
        self.assertEqual(
            output.splitlines(),
            [
                str(first / "node_modules/electron/dist/electron"),
                self.env["RIG_PROFILE_DIR"],
                self.env["RIG_PROFILE_DIR"],
                str(first / "desktop/main.cjs"),
                "first",
            ],
        )
        self.assertIn("Active: first", self.manage("status"))
        self.manage("restore", "second")
        self.assertEqual({p.name for p in self.bin.iterdir()}, {"rig", "Rig", "rig-deploy"})
        for command, version, name, args in [
            (self.bin / "rig", second, "rig", ["a b", "*", "--sidebar"]),
            (first / "target/debug/rig", first, "rig", ["a b", "*"]),
            (self.bin / "rig", second, "rig-core", ["--sidebar"]),
            (self.bin / "rig", second, "rig-core", ["--restore-codex", "a b", "key", "attempt", "ticket"]),
            (first / "target/debug/rig-core", first, "rig-core", ["bridge", "a b"]),
        ]:
            self.assertEqual(
                self.call(command, *args, code=7).splitlines(),
                [str(version / "target/debug" / name), str(self.home),
                 self.env["RIG_PROFILE_DIR"], *args],
            )
        self.call(self.bin / "rig", "--sidebar", "extra", code=1)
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

        # Try to switch after selection, before constructing either path.
        self.env["RIG_PROFILE_DIR"] = str(self.home / "profile")
        self.build("second")
        hook = """
import runpy, subprocess, sys
from pathlib import Path
sys.argv.pop(0)
main = runpy.run_path(sys.argv[0])["main"]
read = main.__globals__["selection"]
def switch():
    state = read()
    assert subprocess.call([Path(sys.argv[0]).with_name("rig-deploy"), "restore", "second"]) == 1
    print("Switch refused during launch", flush=True)
    return state
main.__globals__["selection"] = switch
main()
"""
        output = self.call(
            "/usr/bin/python3", "-I", "-c", hook, self.bin / "Rig", code=1
        )
        self.assertIn("Switch refused during launch", output.splitlines())
        self.assertEqual(active.read_bytes(), b"A\n")
        self.assertIn('"event": "failed"', (self.home / "profile/logs/launcher.log").read_text())

    def test_next_event_survives_interrupted_line(self):
        event = runpy.run_path(str(self.checkout / "deploy/rig-deploy"))["event"]
        profile = self.home / "profile"
        log = profile / "logs/launcher.log"
        log.parent.mkdir(parents=True)
        log.write_text('{"partial":')
        event(profile, self.root / "releases/A", "test", "failed", "startup")
        self.assertEqual(json.loads(log.read_text().splitlines()[-1])["event"], "failed")

    def test_recover(self):
        self.call(self.installer)
        def refused():
            result = subprocess.run([self.bin / "rig", "core", "status"], env=self.env,
                                    capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stderr, b"")
            reply = json.loads(result.stdout)
            self.assertTrue(reply["error"])
            self.assertEqual(reply["outcome"], "notDispatched")

        refused()
        self.build("good")
        bad = self.build("bad")
        self.manage("restore", "bad")
        cli = bad / "target/debug/rig"
        cli.write_text("broken")
        refused()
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
        self.call(self.bin / "rig", "--sidebar", code=1)
        self.manage("restore", "good")


if __name__ == "__main__":
    unittest.main()
