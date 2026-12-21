"""Offline Herdr restart scenario. The native smoke launcher owns isolation."""

import json
import os
import shutil
import sqlite3
import subprocess as sp
import sys
from pathlib import Path


def restart():
    from native import APP, DB, ROOT, conversation, output, read, request, until
    from sidebar.preview import clone

    def command(action, **args):
        return read(APP, "do", action, json.dumps(args))

    def launch():
        app = sp.Popen([APP], stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        until(
            lambda: (
                sp.run([APP, "status"], check=False, capture_output=True, timeout=2).returncode == 0
            )
        )
        if "frame-welcome" in read(APP, "status")["overlays"]:
            output("xdotool", "mousemove", "945", "110", "click", "1")
            until(lambda: not read(APP, "status")["overlays"])
        return app

    def close():
        assert command("window.close")["ok"]
        app.wait(timeout=8)

    def pins():
        return {r["key"]: r["terminal"] for r in read("./rig-pages", "--sidebar", DB)}

    def applications():
        return {
            t["terminal"]: t["app"]
            for s in read(APP, "ls")["spaces"]
            for tab in s["tabs"]
            for t in tab["terminals"]
        }

    def capture(name, count, offset=0, agents=None, agent_offset=None):
        # Count the cyan wash at the left inset of both lists in the stock light theme.
        path = ROOT / (name + ".png")

        def painted():
            status = read(APP, "status")
            assert not status["errors"] and status["layout"] == "rig-preview", status
            output(APP, "shot", path)
            strip = sp.check_output(["magick", path, "-crop", "1x720+12+0", "-depth", "8", "rgb:-"])
            pixels = [
                b - r >= 10 and g - r >= 10 for r, g, b in zip(strip[::3], strip[1::3], strip[2::3])
            ]
            # Check the expected row positions as well as the total number of marks.
            for start, end in ((77, 390), (457, 720)):
                expected, inset = count, offset
                if start == 457:
                    if agents is not None:
                        expected = agents
                    if agent_offset is not None:
                        inset = agent_offset
                if abs(sum(pixels[start:end]) - expected * 42) > 6:
                    return False
                if not all(pixels[start + 26 + inset + i * 46 + 20] for i in range(expected)):
                    return False
            return True

        until(painted)
        print(name, "verified both lists", flush=True)

    config = ROOT / ".claude-test"
    config.mkdir()
    (config / ".claude.json").write_text('{"hasCompletedOnboarding":true}')
    output("ccam", "import", config, "--name", "beta", "-y")
    (ROOT / ".codex").mkdir()
    (ROOT / ".codex/config.toml").write_text(
        'model_provider="fixture"\nmodel="gpt-5"\ncheck_for_update_on_startup=false\n'
        '[model_providers.fixture]\nname="fixture"\nbase_url="http://127.0.0.1:1/v1"\n'
        'wire_api="responses"\n[projects."/fixture"]\ntrust_level="trusted"\n'
    )
    output("codex", "app-server", "daemon", "start")
    app = launch()
    request(op="create", token="root")
    request(op="save", page={"id": 1, "title": "Rendering", "body": ""})
    keys = {}
    for provider in ("claude", "codex"):
        preview = conversation("preview", provider=provider)["preview"]
        keys[provider] = preview["key"]
        conversation("start", preview=preview, confirmed=False)
        assert conversation("open", key=preview["key"])["message"].startswith("Pane selected")
    live = pins()
    assert len(live) == 2
    codex = live[keys["codex"]]
    ordinary = command(
        "space.new",
        name="Rig #2 · Rendering",
        folder="/fixture",
        machine="",
        argv=["codex", "--no-daemon"],
    )["terminal"]
    until(lambda: applications().get(ordinary) == "codex")

    # Give the competing default a real, independently verifiable terminal.
    default = ROOT / ".local/share/rig/pages.sqlite"
    default.parent.mkdir(parents=True)
    request(database=default, op="create", token="default")
    request(database=default, op="save", page={"id": 1, "title": "Default", "body": ""})

    def default_conversation(action, **params):
        return request(
            database=default, op="conversation", page=1, request=dict(action=action, **params)
        )

    preview = default_conversation("preview", provider="codex")["preview"]
    default_conversation("start", preview=preview, confirmed=False)
    assert default_conversation("open", key=preview["key"])["message"].startswith("Pane selected")
    (default_row,) = read("./rig-pages", "--sidebar", default)
    default_terminal = default_row["terminal"]
    until(lambda: applications().get(default_terminal) == "codex")
    for terminal in [live[keys["claude"]], codex, ordinary, default_terminal]:
        command("terminal.pin", terminal=terminal, pinned=True)
    clone(command, output, read, until)
    close()
    home = ROOT / ".config/herdr-app"
    with sqlite3.connect(DB) as db:
        db.execute("CREATE TABLE conversation_names (rig TEXT PRIMARY KEY, name TEXT NOT NULL)")
        db.executemany("INSERT INTO conversation_names VALUES (?,?)",
                       [(keys["claude"], "Shader compiler"), (keys["codex"], "Review lighting")])
    labels = read("./rig-pages", "--sidebar", DB)
    assert {(r["pageId"], r["name"]) for r in labels} == {
        ("1", "Shader compiler"), ("1", "Review lighting")
    }
    # Keep process and launch checks in the helper while Core owns SQLite.
    binaries = (ROOT / "rig-pages").resolve().parent
    with sp.Popen([binaries / "rig-core", "serve", "--profile", ROOT],
                  stdout=sp.DEVNULL) as core:
        try:
            until(lambda: sp.run([binaries / "rig", "core", "status", "--profile", ROOT],
                                 capture_output=True, timeout=2).returncode == 0)
            assert read("./rig-pages", "--sidebar", DB) == labels
            app = launch()
            assert pins() == live
            capture("named", 2)
            assert core.poll() is None
        finally:
            core.terminate()
            assert core.wait(timeout=5) == 0

    def click(y):
        output("xdotool", "mousemove", "85", str(y), "click", "1")

    order = [s["id"] for s in read(APP, "ls")["spaces"]]
    output("xdotool", "mousemove", "85", "123", "mousedown", "1",
           "mousemove", "85", "88", "mouseup", "1")
    assert [s["id"] for s in read(APP, "ls")["spaces"]] == order
    click(88)
    click(470)
    capture("folded", 0)
    command("agent.select", index=1)
    until(lambda: read(APP, "status")["agent"] == ordinary)
    click(88)
    click(470)
    capture("expanded", 2)
    click(123)
    until(lambda: read(APP, "status")["agent"] == live[keys["claude"]])
    selected = set()
    for index, y in enumerate((503, 548), 1):
        command("agent.focus", terminal=ordinary)
        until(lambda: read(APP, "status")["agent"] == ordinary)
        click(y)
        until(lambda: read(APP, "status")["agent"] in live.values())
        target = read(APP, "status")["agent"]
        selected.add(target)
        command("agent.focus", terminal=ordinary)
        until(lambda: read(APP, "status")["agent"] == ordinary)
        command("agent.select", index=index)
        until(lambda: read(APP, "status")["agent"] == target)
    assert selected == set(live.values())
    assert pins() == live
    close()
    source = home / "mods/rig-side/source.js"
    installed = 'export const source = {binary: "/fixture/.local/bin/rig-pages"};\n'
    source.write_text(installed)
    active = ROOT / ".local/opt/rig/active"
    active.write_text("A\n")
    # Start App directly before the selected profile is available.
    profile = ROOT / "selected profile"
    os.environ["RIG_PROFILE_DIR"] = str(profile)
    app = launch()
    capture("missing", 0)
    assert not profile.exists()
    close()
    os.environ["RIG_PROFILE_DIR"] = str(ROOT)
    app = launch()
    capture("installed", 2)
    alias = ROOT / "other"
    alias.mkdir()
    extra = alias / DB.name
    extra.hardlink_to(DB)
    assert sp.run(["./rig-pages", "--sidebar", extra], capture_output=True, timeout=5).returncode != 0
    extra.unlink()
    assert pins() == live
    # Copy at exactly the same name. The saved terminal argv still matches,
    # but only the original database inode may identify the live clients.
    parked = ROOT / "parked.sqlite"
    DB.rename(parked)
    shutil.copyfile(parked, DB)
    capture("foreign", 0)
    parked.replace(DB)
    capture("original", 2)
    # Clear cached matches before testing both original helper bindings under B.
    active.write_text("unknown\n")
    capture("unavailable", 0)
    active.write_text("B\n")
    capture("retained", 2)
    active.write_text("unknown\n")
    capture("unavailable-again", 0)
    active.write_text("A\n")
    capture("recovered", 2)
    close()
    del os.environ["RIG_PROFILE_DIR"]
    app = launch()
    capture("default", 1, offset=96)
    close()

    # Desktop passes only the database to its core. No profile variable here.
    assert conversation("open", key=keys["codex"])["message"].startswith("Pane selected")
    capture("automatic", 2)

    def app_pid():
        return output("pgrep", "-x", APP).strip()

    started = Path("/proc") / app_pid()
    assert b"RIG_PROFILE_DIR=/fixture" in (started / "environ").read_bytes().split(b"\0")
    assert default_conversation("open", key=preview["key"])["message"].startswith("Pane selected")
    # A second invocation may still be forwarding to the original window.
    until(lambda: app_pid() == started.name)
    assert pins() == live and applications()[ordinary] == "codex"
    assert applications()[default_terminal] == "codex"
    shell_env = ROOT / "shell-env"
    command(
        "space.new",
        machine="",
        folder="/fixture",
        argv=["/bin/bash", "-c", 'echo "${RIG_PROFILE_DIR-unset}" > /fixture/shell-env; exec bash'],
    )
    until(lambda: shell_env.exists() and shell_env.stat().st_size)
    assert shell_env.read_text().strip() == "unset"
    capture("running", 2)
    assert command("window.close")["ok"]
    until(lambda: not started.exists())

    data = ROOT / "data"
    data.mkdir()
    (data / "rig").symlink_to(ROOT)
    os.environ["XDG_DATA_HOME"] = str(data)
    app = launch()
    capture("xdg-link-refused", 0)
    close()
    del os.environ["XDG_DATA_HOME"]
    os.environ["RIG_PROFILE_DIR"] = str(ROOT)
    app = launch()
    capture("physical", 2)
    assert source.read_text() == installed
    output("hc", "keys", codex, "ctrl+d")
    until(lambda: codex not in pins().values())
    capture("detached", 1)
    close()
    app = launch()
    capture("restored", 1)
    assert read("hc", "get", codex)["state"] == "live"
    terminals = applications()
    assert not terminals[codex] and terminals[ordinary] == "codex", terminals
    # No Check or Open reconciled the ended attempt. The shell still has the old argv.
    assert keys["codex"] in read("hc", "get", codex)["argv"]
    assert list(pins().values()) == [t for t in live.values() if t != codex]
    # An ordinary peer in the same tab must keep its own detail on page fold.
    tab, = [tab for space in read(APP, "ls")["spaces"] for tab in space["tabs"]
            if any(t["terminal"] == live[keys["claude"]] for t in tab["terminals"])]
    pane = tab["terminals"][0]["pane"]
    command("tab.rename", id=tab["id"], name="Rig lead")
    peer = command("pane.split", direction="right", pane=pane)["terminal"]
    output("hc", "keys", peer, *"codex", "space", *"--no-daemon", "enter")
    until(lambda: applications().get(peer) == "codex")
    command("terminal.pin", terminal=peer, pinned=True)
    command("pane.focus", pane=pane)
    until(lambda: read(APP, "status")["agent"] == live[keys["claude"]])
    capture("split", 1, agent_offset=30)
    click(500)
    capture("split-fold", 1, agents=0)

    def peer_label(name):
        return sp.check_output(["magick", ROOT / (name + ".png"), "-crop",
                                "162x22+38+461", "-depth", "8", "rgb:-"])

    assert peer_label("split") == peer_label("split-fold")
    click(470)
    until(lambda: read(APP, "status")["agent"] == peer)
    click(500)
    capture("split-open", 1, agent_offset=30)
    close()


if __name__ == "__main__":
    launcher = Path(__file__).resolve().parents[1] / "native-smoke.py"
    os.execl(sys.executable, sys.executable, launcher, "--restart", *sys.argv[1:])
