"""Runs only in native-smoke.py's private bubblewrap fixture."""

import json
import time
from pathlib import Path

from .refresh import assemble


def clone(command, output, read, until):
    home = Path("/fixture/.config/herdr-app")
    assert output("herdr-app", "--version").strip() == "herdr-app 0.1.21"
    command("mod.clone", name="sheet-side", **{"as": "rig-side"})
    mod = home / "mods/rig-side"
    assemble(mod)
    source = {"binary": str(Path("/fixture/rig-pages").resolve()), "database": "/fixture/pages.sqlite"}
    (mod / "source.js").write_text("export const source = " + json.dumps(source) + ";\n")
    print(output("herdr-app", "check", mod))
    command("layout.clone", name="main", **{"as": "rig-preview"})
    path = home / "layouts/rig-preview.json"
    layout = json.loads(path.read_text())
    sidebar = next(n for n in layout["children"] if n["id"] == "sidebar")
    lists = next(n for n in sidebar["children"] if n["id"] == "sidebar-lists")
    for part in ("spaces", "agents"):
        block = next(n for n in lists["children"] if n["id"] == part)
        assert block["content"] == {"mod": "sheet-side", "props": {"part": part}}
        block["content"]["mod"] = "rig-side"
    path.write_text(json.dumps(layout))
    until(lambda: read("herdr-app", "status")["layout"] == "rig-preview")
    time.sleep(2.6)
