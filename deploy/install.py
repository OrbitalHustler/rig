#!/usr/bin/python3 -I
"""Bootstrap the launcher and desktop entry without selecting a release."""

import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory


def install():
    source = Path(__file__).resolve().parent
    home = Path(os.environ.get("HOME", ""))
    data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
    if not home.is_absolute() or not data.is_absolute():
        sys.exit("Expected absolute HOME and XDG data paths")
    if any(c in str(home) for c in '\\"$`%\n\r\t='):
        sys.exit("Unsupported character in desktop entry path")

    local = home / ".local"
    commands = local / "bin"
    if (
        commands.is_symlink()
        or (local / "opt").is_symlink()
        or (local / "opt/rig").is_symlink()
        or (local / "opt/rig/releases").is_symlink()
    ):
        sys.exit("Expected real local bin, opt and release directories")
    icon = local / "opt/rig/rig.png"
    menu = f"""[Desktop Entry]
Type=Application
Name=Rig
Exec="{commands}/Rig"
Icon={icon}
Terminal=false
Categories=Development;
"""
    files = {
        commands / "rig-deploy": ((source / "rig-deploy").read_bytes(), 0o755),
        icon: ((source.parent / "desktop/rig.png").read_bytes(), 0o644),
        data / "applications/dev.rig.Rig.desktop": (menu.encode(), 0o644),
    }
    aliases = [commands / name for name in ("rig", "Rig", "rig-pages")]

    for path in aliases:
        if os.path.lexists(path) and (
            not path.is_symlink() or os.readlink(path) != "rig-deploy"
        ):
            sys.exit(f"Refusing to replace {path}")
    for path, (content, mode) in files.items():
        if os.path.lexists(path) and (
            path.is_symlink()
            or not path.is_file()
            or path.read_bytes() != content
            or path.stat().st_mode & 0o7777 != mode
        ):
            sys.exit(f"Refusing to replace {path}")

    (local / "opt/rig/releases").mkdir(parents=True, exist_ok=True)
    for path, (content, mode) in files.items():
        if path.exists():
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=path.parent) as scratch:
            temp = Path(scratch) / "file"
            temp.write_bytes(content)
            temp.chmod(mode)
            os.link(temp, path)
    for path in aliases:
        if not path.is_symlink():
            path.symlink_to("rig-deploy")


if __name__ == "__main__":
    try:
        install()
    except OSError as error:
        sys.exit(f"Install failed: {error}")
