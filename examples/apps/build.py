"""Build one local Rig bundle using this interpreter as its fixed runtime."""

import argparse
import json
import shutil
import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from tempfile import TemporaryDirectory


def check_runtime():
    if sys.version_info[:2] != (3, 12) or sys.prefix == sys.base_prefix:
        raise SystemExit("Run build.py with the Python 3.12 virtual environment.")
    pins = Path(__file__).with_name("requirements.txt")
    for line in pins.read_text().splitlines():
        package, required = line.split("==")
        try:
            if version(package) == required:
                continue
        except PackageNotFoundError:
            pass
        raise SystemExit(f"Expected {line}. Sync the runtime from {pins}.")


def build(source, output):
    check_runtime()
    manifest = json.loads((source / "rig.json").read_text())
    # Resolving the venv symlink would silently select the base interpreter.
    manifest["command"][0] = sys.executable
    if (source / "frontend").resolve() in output.resolve().parents:
        raise SystemExit("Choose an output directory outside the frontend.")
    if output.exists():
        raise SystemExit(f"Choose a new output directory. {output} already exists.")
    with TemporaryDirectory(dir=output.parent) as scratch:
        bundle = Path(scratch) / "bundle"
        bundle.mkdir()
        for file in ("backend.py", "server.py"):
            shutil.copyfile(source / file, bundle / file)
        shutil.copytree(source / "frontend", bundle / "frontend")
        (bundle / "rig.json").write_text(json.dumps(manifest, indent=2) + "\n")
        bundle.rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="directory containing rig.json")
    parser.add_argument("output", type=Path, help="new bundle directory")
    args = parser.parse_args()
    build(args.source, args.output)
