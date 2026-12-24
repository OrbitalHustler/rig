"""Build a blank prior database with the checkout's real migration registry."""
from contextlib import closing
import functools
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile

# The launcher tests replace HOME and PATH before invoking the installer.
BUILD_ENV = os.environ.copy()


@functools.cache
def schema(version):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "pages.sqlite"
        subprocess.run(
            ["cargo", "test", "--locked", "--quiet", "-p", "rig-pages", "--lib",
             "versions::tests::export_fixture", "--", "--exact", "--ignored"],
            cwd=Path(__file__).resolve().parents[1], check=True, stdout=subprocess.DEVNULL,
            env=dict(BUILD_ENV, RIG_FIXTURE_FILE=str(path), RIG_FIXTURE_VERSION=str(version)),
        )
        with closing(sqlite3.connect(path)) as db:
            assert db.execute("PRAGMA user_version").fetchone() == (version,)
        return path.read_bytes()
