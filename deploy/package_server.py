"""Create a reproducible archive containing only the headless runtime."""

import gzip
import os
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


def package(arch):
    machine = {"x86_64": 62, "aarch64": 183}[arch]
    release = Path(f"target/{arch}-unknown-linux-musl/release")
    files = {}
    for name in ("rig", "rig-core"):
        path = release / name
        with path.open("rb") as source:
            header = source.read(20)
        if (
            header[:6] != b"\x7fELF\x02\x01"
            or int.from_bytes(header[18:20], "little") != machine
        ):
            sys.exit(f"Wrong architecture for {path}")
        info = subprocess.check_output(
            ["readelf", "-lWd", path], env={**os.environ, "LC_ALL": "C"}
        )
        if b"INTERP" in info or b"(NEEDED)" in info:
            sys.exit(f"Expected a static executable at {path}")
        files[f"target/debug/{name}"] = path
    output = Path(f"target/rig-server-linux-{arch}.tar.gz")
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        path_out = Path(tmp) / "server.tar.gz"
        with (
            path_out.open("wb") as raw,
            gzip.GzipFile(
                filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=6
            ) as compressed,
            tarfile.open(fileobj=compressed, mode="w|") as archive,
        ):
            for name, path in files.items():
                member = tarfile.TarInfo(name)
                member.mode = 0o700 if name.startswith("target/") else 0o600
                member.size = path.stat().st_size
                with path.open("rb") as source:
                    archive.addfile(member, source)
        os.replace(path_out, output)
    print(output)


if __name__ == "__main__":
    package(sys.argv[1])
