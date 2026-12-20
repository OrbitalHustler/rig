"""Validate or refresh an existing, trusted Rig clone with Herdr App closed."""

import argparse
import hashlib
import json
import shlex
import shutil
import subprocess as sp
import tempfile
from pathlib import Path

ASSETS = Path(__file__).resolve().parent
VERSION = "0.1.21"
PATCHED = ("main.js", "spaces.js", "agents.js")
# Generated files eligible for replacement must come from stock.
STOCK = {
    "spaces.js": "091f9f0a0aa4248fa9b60e745a772422fa1d1ff67f7b764a486996cf5d92ed9a",
    "agents.js": "dca612faf3334d2518b80dda99f6ba11706861f3f5ec5e41abed43e5374e30f4",
}
COPIED = ("rig.js", "associations.js", "rig.svg")
# Exact hashes of recognized earlier Rig clones.
LEGACY = {
    "spaces.js": {
        "d2d524208c2ad67ad5b201bad0cc10ecc2a19b336f479bf0497dd8db7ed2a195",
    },
    "rig.js": {
        "2ef465a8b72c9d6b704eaf4c389cdf9f2e105a0ead9bacf05bd26d00f6c00abc",
        "a437de7ee19fa6478b0ac1bd4b51e169ead817659b4bf163777304e1da668054",
    },
    "agents.js": {
        "829b352046e3f3ae08559f4deb663ab385c19bd87f3c2b7401c40fd106a67145",
        "406823d4e9f839d5f4141962fe8e4ebbec7bf710dd092a487d6d5f47ac6fedae",
    },
    "associations.js": {
        "574b4f8085f515d0957f50cd4caadf5d47dfe1fe17991b5550be52b292c58864",
        "a747353f92ea97b096d7a7988c7c1f0853d250f67f139daf7fc27f7652cf3196",
        "36cc8092bac337d979c2d2993d7d2cc64c1810cabc1596edd34ea0457953f764",
        "284a9175052501c7307074b3d7bf09edef2901a0438ca4c27d6adf7d618d5143",
    },
}


def assemble(mod):
    sp.run(
        ["patch", "--batch", "--forward", "--fuzz=0", "-p0", "-i", ASSETS / "sheet-side.patch"],
        cwd=mod,
        check=True,
    )
    for name in COPIED:
        shutil.copyfile(ASSETS / name, mod / name)


def refresh(home, apply):
    mods = home / "mods"
    clone = mods / "rig-side"
    stock = mods / "sheet-side"
    if any(p.is_symlink() or not p.is_dir() for p in (mods, clone, stock)):
        raise SystemExit("Expected plain mods, rig-side and sheet-side directories")
    for path in [*clone.rglob("*"), *(stock / name for name in PATCHED)]:
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise SystemExit(f"Unsupported file: {path}")
    if not (clone / "source.js").is_file():
        raise SystemExit("Missing source.js")
    origin = json.loads((clone / "mod.json").read_text()).get("cloned_from")
    version = sp.check_output(["herdr-app", "--version"], text=True).strip()
    if origin != {"name": "sheet-side", "version": VERSION} or version != f"herdr-app {VERSION}":
        raise SystemExit(f"Expected a sheet-side clone and Herdr App {VERSION}")

    with tempfile.TemporaryDirectory(dir=home) as work:
        expected = Path(work) / "expected"
        expected.mkdir()
        for name in PATCHED:
            # Herdr mod.clone rewrites self-references in popup menus.
            data = (stock / name).read_bytes()
            if name in STOCK and hashlib.sha256(data).hexdigest() != STOCK[name]:
                raise SystemExit(f"Unexpected sheet-side/{name}, refusing refresh")
            (expected / name).write_bytes(data.replace(b'mod: "sheet-side"', b'mod: "rig-side"'))
        assemble(expected)
        stale = []
        for name in PATCHED + COPIED:
            data = (clone / name).read_bytes()
            if data != (expected / name).read_bytes():
                if hashlib.sha256(data).hexdigest() not in LEGACY.get(name, ()):
                    raise SystemExit(f"Unrecognized changes in {name}, refusing refresh")
                stale.append(name)

        staged = shutil.copytree(clone, Path(work) / "rig-side")
        for name in stale:
            shutil.copyfile(expected / name, staged / name)
        sp.run(["herdr-app", "check", staged], check=True)
        if not stale:
            print(f"Current: {clone}")
            return
        print("Stale:", ", ".join(stale))
        if not apply:
            raise SystemExit(2)

        # Move outside automatic cleanup before either path can hold the original.
        backup = Path(tempfile.mkdtemp(prefix="rig-side-backup-", dir=home)) / "rig-side"
        staged.rename(backup)
        swap = ["mv", "--exchange", "--no-copy", "-T", "--", str(clone), str(backup)]
        print("After successful exchange, undo with:", shlex.join(swap), flush=True)
        sp.run(swap, check=True)
        print(f"Refreshed {clone}. Original saved at {backup}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("home", type=Path, help="Herdr App configuration directory")
    parser.add_argument("--apply", action="store_true", help="exchange the checked copy and clone")
    args = parser.parse_args()
    try:
        refresh(args.home.resolve(strict=True), args.apply)
    except (OSError, ValueError, sp.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
