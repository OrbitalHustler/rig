"""Opt-in Linux compatibility test. No host home, display, network or credentials."""
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess as sp
import sys
import tempfile
import time

ROOT = Path("/fixture")
APP = "herdr-app"
DB = ROOT / "pages.sqlite"


def output(*args):
    return sp.check_output(args, text=True, timeout=15)


def read(*args):
    return json.loads(output(*args))


def until(check):
    deadline = time.monotonic() + 6
    while not check():
        if time.monotonic() > deadline:
            raise TimeoutError(check)
        time.sleep(0.05)


def request(*, database=DB, **op):
    # A fresh process for each operation forces real recovery from disk.
    data = json.dumps(dict(id=1, **op))
    return json.loads(sp.check_output(["./rig-pages", database], input=data.encode(),
                                      timeout=18))["value"]


def conversation(action, page=1, **params):
    return request(op="conversation", page=page, request=dict(action=action, **params))


def parent_trust():
    config = ROOT / ".claude-test"
    config.mkdir()
    settings = config / ".claude.json"
    settings.write_text(json.dumps({"hasCompletedOnboarding": True}))
    output("ccam", "import", config, "--name", "beta", "-y")
    nodes = DB.parent / "nodes"
    for page in (1, 2):
        request(op="create", token=str(page))
        preview = conversation("preview", page)["preview"]
        assert preview["cwd"] == str(nodes / str(page))
        if page == 1:
            assert "projects" not in json.loads(settings.read_text())
        result = conversation("start", page, preview=preview, confirmed=False)
        assert len(result["rows"]) == page and all(r["bound"] for r in result["rows"]), result
        projects = json.loads(settings.read_text())["projects"]
        assert [k for k, v in projects.items() if v.get("hasTrustDialogAccepted")] == [str(nodes)]
        jobs = read("ccam", "run", "beta", "agents", "--json", "--all")
        assert len(jobs) == page
        assert [j["cwd"] for j in jobs if j["name"] == "rig-" + preview["key"]] == [preview["cwd"]]
    print("Only the managed root is trusted, both new pages have bound jobs")


def exercise():
    project = DB.parent / "nodes" / "1"
    config = ROOT / ".claude-test"
    config.mkdir()
    (config / ".claude.json").write_text(json.dumps({
        "hasCompletedOnboarding": True,
    }))
    output("ccam", "import", config, "--name", "beta", "-y")
    request(op="create", token="root")
    keys = []
    with sqlite3.connect(DB) as db:
        def terminal(key):
            row = db.execute("SELECT pin FROM conversations WHERE rig=?", (key,)).fetchone()
            return json.loads(row[0])["terminal"]

        def show(key):
            message = conversation("open", key=key)["message"]
            assert message.startswith("Pane selected"), message
            address = terminal(key)
            focused = read(APP, "status")["focused_pane"]
            panes = [p["pane"] for space in read(APP, "ls")["spaces"]
                     for tab in space["tabs"] for p in tab["terminals"]
                     if p["terminal"] == address]
            assert panes == [focused]
            return address

        for marker in ["aaaa", "bbbb"]:
            preview = conversation("preview")["preview"]
            assert preview["cwd"] == str(project)
            key = preview["key"]
            keys.append(key)
            for _ in range(2):
                result = conversation("start", preview=preview, confirmed=False)
                assert result["rows"][-1]["bound"], result
            session = db.execute("SELECT session FROM conversations WHERE rig=?", (key,)).fetchone()[0]
            inventory = read("ccam", "run", "beta", "agents", "--json")
            assert len(inventory) == len(keys)
            assert [a["sessionId"] for a in inventory if a["name"] == "rig-" + key] == [session]
            assert key != session
            if len(keys) == 1:
                # Remove only the fixture client after listing, before space.new.
                client = ROOT / ".local/bin" / APP
                saved = client.with_suffix(".saved")
                client.rename(saved)
                client.write_text("""#!/bin/sh
if [ "$1" = ls ]; then
    /usr/bin/unlink "$0" || exit 1
    echo '{"spaces":[]}'
fi
""")
                client.chmod(0o700)
                message = conversation("open", key=key)["message"]
                assert "Open again to retry" in message, message
                saved.rename(client)
            address = show(key)
            assert len(read(APP, "ls")["spaces"]) == len(keys)
            assert len(read("ccam", "run", "beta", "agents", "--json")) == len(keys)
            # A resize can clip the tail of the visible banner. Verify the
            # full inventory identity above and the exact native selector here.
            selector = next(a["id"] for a in inventory if a["sessionId"] == session)
            until(lambda: read("hc", "get", address).get("foreground", {}).get("argv", [])[-2:]
                  == ["attach", selector])
            until(lambda: "rig-" + key[:18] in output("hc", "read", address))
            output("hc", "keys", address, *marker)
            until(lambda: marker in output("hc", "read", address))

        output(APP, "do", "window.close")
        until(lambda: sp.run([APP, "ls"], capture_output=True, timeout=3).returncode != 0)
        for i in [0, 1, 0]:
            address = show(keys[i])
            until(lambda: ["aaaa", "bbbb"][i] in output("hc", "read", address))
        assert len(read(APP, "ls")["spaces"]) == 2
        output("hc", "keys", address, "ctrl+z")
        until(lambda: "Attachment ended" in conversation("check", key=keys[0])["message"])
        replacement = show(keys[0])
        assert replacement != address
        until(lambda: "aaaa" in output("hc", "read", replacement))
        # Replay recovery against a stale process incarnation. All the external
        # evidence (terminal, foreground argv, selector and PID) still matches.
        show(keys[1])
        before = read(APP, "status")["focused_pane"]
        original = db.execute("SELECT pin FROM conversations WHERE rig=?", (keys[0],)).fetchone()[0]
        assert len(read("./rig-pages", "--sidebar", DB)) == 2
        stale = json.loads(original)
        stale["start"] = "earlier-boot:123"
        db.execute("UPDATE conversations SET pin=? WHERE rig=?", (json.dumps(stale), keys[0]))
        db.commit()
        assert [r["key"] for r in read("./rig-pages", "--sidebar", DB)] == [keys[1]]
        assert "Attachment ended" in conversation("open", key=keys[0])["message"]
        assert read(APP, "status")["focused_pane"] == before
        assert len(read(APP, "ls")["spaces"]) == 3

        # Restore the fixture's original evidence for the next independent case.
        nonce = read("hc", "get", replacement)["argv"][-1]
        db.execute("UPDATE conversations SET nonce=?,pin=? WHERE rig=?", (nonce, original, keys[0]))
        db.commit()
        show(keys[0])
        # Switching the same process to the agent picker invalidates argv.
        output("hc", "keys", replacement, "ctrl+u", "left")
        until(lambda: "agents" in read("hc", "get", replacement).get("foreground", {}).get("argv", []))
        show(keys[1])
        before = read(APP, "status")["focused_pane"]
        assert [r["key"] for r in read("./rig-pages", "--sidebar", DB)] == [keys[1]]
        assert "unverified" in conversation("open", key=keys[0])["message"]
        assert read(APP, "status")["focused_pane"] == before
        assert len(read(APP, "ls")["spaces"]) == 3
        assert len(read("ccam", "run", "beta", "agents", "--json")) == 2
    print("Native offline launch, restart, focus, detach and stale foreground passed")


def labels(custom=False):
    """Stock main or a disposable derivative on 1280x768 Xvfb."""
    import http.server
    import threading

    working = threading.Event()

    class Model(http.server.BaseHTTPRequestHandler):
        # Hold a real Codex turn in progress throughout the captures.
        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            working.set()
            time.sleep(60)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    game = ROOT / "Godot"
    game.mkdir()
    user = ROOT / ".codex"
    user.mkdir()
    (user / "config.toml").write_text(f"""model_provider = "fixture"
model = "gpt-5"
check_for_update_on_startup = false
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:{server.server_port}/v1"
wire_api = "responses"
[projects."/fixture/Godot"]
trust_level = "trusted"
""")
    config = ROOT / ".claude-test"
    config.mkdir()
    (config / ".claude.json").write_text(json.dumps({"hasCompletedOnboarding": True}))
    output("ccam", "import", config, "--name", "beta", "-y")

    def spaces():
        return read(APP, "ls")["spaces"]

    def command(action, **params):
        return read(APP, "do", action, json.dumps(params))

    def click(x, y):
        output("xdotool", "mousemove", str(x), str(y), "click", "1")
        time.sleep(0.35)

    def capture(name, x=850, y=550):
        output("xdotool", "mousemove", str(x), str(y))
        time.sleep(0.35)
        status = read(APP, "status")
        assert status["layout"] == ("rig-preview" if custom else "main") and not status["overlays"], status
        assert not status["errors"], status
        output(APP, "shot", ROOT / (name + ".png"))

    def show(page):
        key = keys[page]
        message = conversation("open", page, key=key)["message"]
        assert message.startswith("Pane selected"), message
        with sqlite3.connect(DB) as db:
            pin, session = db.execute("SELECT pin,session FROM conversations WHERE rig=? AND page=?",
                                      (key, page)).fetchone()
        address = json.loads(pin)["terminal"]
        (space, term), = [(s, t) for s in spaces() for tab in s["tabs"]
                          for t in tab["terminals"] if t["terminal"] == address]
        assert term["pane"] == read(APP, "status")["focused_pane"]
        jobs = read("ccam", "run", "beta", "agents", "--json")
        job, = [a for a in jobs if a["name"] == "rig-" + key]
        assert job["sessionId"] == session
        assert read("hc", "get", address)["foreground"]["argv"][-2:] == ["attach", job["id"]]
        return space["id"], address, session

    title = "Rendering shaders in the Godot viewport at high resolution with dynamic lighting"
    keys, original = {}, {}
    for page in (1, 2):
        request(op="create", token=str(page))
        request(op="save", page=dict(id=page, title=title, body="Private note"))
        preview = conversation("preview", page)["preview"]
        keys[page] = preview["key"]
        result = conversation("start", page, preview=preview, confirmed=False)
        assert result["rows"][-1]["bound"], result
        original[page] = show(page)
        if custom and page == 2:
            # Test the stock git tail without commits or touching a real checkout.
            output("git", "init", "-b", "shader", preview["cwd"])
        assert next(s["name"] for s in spaces() if s["id"] == original[page][0]) == f"Rig #{page} · {title}"
    codex = command("space.new", name="Godot", folder=str(game), machine="",
                    argv=["codex", "--no-daemon", "Review the renderer"])
    assert working.wait(8), output("hc", "read", codex["terminal"])
    until(lambda: "Working" in output("hc", "read", codex["terminal"]))
    if "frame-welcome" in read(APP, "status")["overlays"]:
        click(945, 110)
    command("space.move", id=original[2][0], index=1)
    order = [s["id"] for s in spaces()]
    assert order[0] == original[2][0]
    if custom:
        from sidebar.preview import clone
        assert len(read("./rig-pages", "--sidebar", DB)) == 2
        command("tab.rename", id=spaces()[0]["tabs"][0]["id"], name="Shader compilation")
        clone(command, output, read, until)
    capture("idle")
    click(245, 504)  # Expand stock Idle below Working.
    capture("priority")
    if custom:
        click(85, 123)
        assert read(APP, "status")["agent"] == original[2][1]
        capture("hover", 110, 584)
        # Both idle agents are native peers. Do not assume their recency.
        targets = []
        for index, y in [(2, 540), (3, 584)]:
            click(110, y)
            targets.append(read(APP, "status")["agent"])
            command("agent.select", index=index)
            assert read(APP, "status")["agent"] == targets[-1]
        assert set(targets) == {original[1][1], original[2][1]}, targets
        command("agent.select", index=1)
        assert read(APP, "status")["agent"] == codex["terminal"]
        command("terminal.pin", terminal=original[1][1], pinned=True)
        time.sleep(0.5)
        command("agent.select", index=1)
        assert read(APP, "status")["agent"] == original[1][1]
        capture("pinned")
        command("terminal.pin", terminal=original[1][1], pinned=False)
        time.sleep(0.5)
        settings = ROOT / ".config/herdr-app/settings.json"
        settings.write_text(json.dumps(dict(json.loads(settings.read_text()), appearance="dark")))
        time.sleep(0.9)
        capture("dark", 110, 540)
        capture("git-hover", 105, 123)
        click(105, 123)
        command("layout.resize", id="sidebar", px=202)
        capture("narrow")
        command("layout.resize", id="sidebar", px=268)
        time.sleep(0.4)
    click(238, 411)  # Agents sort menu.
    click(307, 493)  # Grouped by space.
    capture("by-space")
    assert "Working" in output("hc", "read", codex["terminal"])
    assert [s["id"] for s in spaces()] == order

    if custom:
        # Emulate a pre-upgrade pin. The link must still open, without decoration.
        with sqlite3.connect(DB) as db:
            saved = db.execute("SELECT pin FROM conversations WHERE rig=?", (keys[1],)).fetchone()[0]
            legacy = json.loads(saved)
            del legacy["selector"]
            db.execute("UPDATE conversations SET pin=? WHERE rig=?", (json.dumps(legacy), keys[1]))
        assert len(read("./rig-pages", "--sidebar", DB)) == 1
        assert show(1) == original[1]
        time.sleep(2.4)
        capture("legacy")
        tab = next(s for s in spaces() if s["id"] == original[1][0])["tabs"][0]
        command("tab.rename", id=tab["id"], name="rig-" + keys[1])
        command("layout.resize", id="sidebar", px=44)
        time.sleep(0.6)
        output("xdotool", "mousemove", "21", "435")
        time.sleep(1.2)
        output(APP, "shot", ROOT / "rail.png")
        command("layout.resize", id="sidebar", px=268)
        command("tab.rename", id=tab["id"], name="")
        with sqlite3.connect(DB) as db:
            db.execute("UPDATE conversations SET pin=? WHERE rig=?", (saved, keys[1]))
        assert len(read("./rig-pages", "--sidebar", DB)) == 2
        time.sleep(2.4)
        # Read failure must clear prior decoration without writing to the profile.
        away = ROOT / "temporarily-unavailable"
        DB.rename(away)
        try:
            time.sleep(2.4)
            capture("unavailable")
            assert not DB.exists()
        finally:
            away.rename(DB)

    # A personal label and a collision must not influence selection.
    command("space.rename", id=original[1][0], name="My review")
    command("space.rename", id=codex["space"], name=f"Rig #1 · {title}")
    request(op="save", page=dict(id=1, title="Frame timing", body="Private note"))
    for page in (2, 1):
        assert show(page) == original[page]
    assert [s["id"] for s in spaces()] == order
    names = {s["id"]: s["name"] for s in spaces()}
    assert names[original[1][0]] == "My review"
    assert names[codex["space"]] == f"Rig #1 · {title}"
    if custom:
        time.sleep(2.4)
        capture("collision")
    command("space.rename", id=codex["space"], name="Godot")
    output("hc", "keys", original[1][1], "ctrl+z")
    until(lambda: "Attachment ended" in conversation("check", key=keys[1])["message"])
    new, terminal, session = show(1)
    assert terminal != original[1][1] and session == original[1][2]
    assert [s["id"] for s in spaces() if s["id"] != new] == order
    names = {s["id"]: s["name"] for s in spaces()}
    assert names[new] == "Rig #1 · Frame timing" and names[original[1][0]] == "My review"
    assert len(read("ccam", "run", "beta", "agents", "--json")) == 2
    if custom:
        time.sleep(2.5)
        assert len(read("./rig-pages", "--sidebar", DB)) == 2
    capture("reattached")
    if custom:
        mixed = command("tab.new", space=new, folder=str(game), name="Physics",
                        argv=["codex", "--no-daemon", "Review the collision shape"], focus=False)
        until(lambda: "Working" in output("hc", "read", mixed["terminal"]))
        capture("mixed")
        command("layout.resize", id="spaces", weight=0.23)
        time.sleep(0.5)
        command("space.select", id=original[2][0])
        command("space.select", id=new)
        capture("scrolled")
        command("layout.switch", name="main")
        until(lambda: read(APP, "status")["layout"] == "main")
    print("Labels, working Codex, manual order, collision, focus and reattach passed")


def sidebar():
    labels(custom=True)


def scripted_model(reply="fixture-confirmed"):
    import http.server
    import threading

    requests = []

    class Model(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            requests.append(body)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            item = dict(type="message", id="msg_1", role="assistant",
                        content=[dict(type="output_text", text=reply(body) if callable(reply) else reply)])
            for event in [
                dict(type="response.created", response=dict(id="resp_1")),
                dict(type="response.output_item.done", output_index=0, item=item),
                dict(type="response.completed",
                     response=dict(id="resp_1", status="completed", output=[item])),
            ]:
                self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    home = ROOT / ".codex"
    home.mkdir(exist_ok=True)
    (home / "config.toml").write_text(f"""model_provider = "fixture"
model = "gpt-5"
check_for_update_on_startup = false
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:{server.server_port}/v1"
wire_api = "responses"
""")
    return home, requests


def codex():
    """Shared daemon, actual native clients, one simulated turn, no account."""
    import os
    import signal
    from concurrent.futures import ThreadPoolExecutor
    from sidebar.preview import clone

    def command(action, **params):
        return read(APP, "do", action, json.dumps(params))

    def daemon():
        drift = Path("/old").exists()
        cli = "/old/bin/codex" if drift else "codex"
        pid = read(cli, "app-server", "daemon", "start")["pid"]
        versions = read("codex", "app-server", "daemon", "version")
        expected = "0.157.1" if drift else versions["cliVersion"]
        assert not drift or versions["cliVersion"] == "0.177.3", versions
        assert versions["managedCodexVersion"] == versions["appServerVersion"] == expected, versions
        print(versions, flush=True)
        return pid

    home, requests = scripted_model()
    pid = daemon()
    config = ROOT / ".claude-test"
    config.mkdir()
    (config / ".claude.json").write_text(json.dumps({"hasCompletedOnboarding": True}))
    output("ccam", "import", config, "--name", "beta", "-y")
    request(op="create", token="root")
    request(op="save", page=dict(id=1, title="Rendering", body="Private note marker"))
    cwd = ROOT / "nodes/1"
    db = sqlite3.connect(DB)

    def record(key):
        return db.execute("SELECT session,pin FROM conversations WHERE rig=?", (key,)).fetchone()

    def pin(key):
        return json.loads(record(key)[1])

    def sidebar_keys():
        return {r["key"] for r in read("./rig-pages", "--sidebar", DB)}

    def show(key):
        message = conversation("open", key=key)["message"]
        assert message.startswith("Pane selected"), message
        t = pin(key)["terminal"]
        if key != claude:
            thread = record(key)[0]
            info = read("hc", "get", t)
            assert info["title"] == thread[:29] + "..."
            argv = Path(f"/proc/{pin(key)['pid']}/cmdline").read_bytes().split(b"\0")
            assert argv[-5:] == [b"--remote", b"unix://", b"resume", thread.encode(), b""]
        panes = [p["pane"] for s in read(APP, "ls")["spaces"] for tab in s["tabs"]
                 for p in tab["terminals"] if p["terminal"] == t]
        assert panes == [read(APP, "status")["focused_pane"]]
        return t

    def release(key):
        assert "Attachment ended" in conversation("check", key=key)["message"]
        if record(key)[1]:
            assert pin(key)["ticket"]
            before = read(APP, "ls")["spaces"]
            assert "Attachment ended" in conversation("open", key=key)["message"]
            assert len(read(APP, "ls")["spaces"]) == len(before)
        assert record(key)[1] is None

    def detach(key):
        output("hc", "keys", pin(key)["terminal"], "ctrl+d")
        until(lambda: key not in sidebar_keys())
        release(key)

    def capture(name):
        time.sleep(0.5)
        assert not read(APP, "status")["errors"]
        output(APP, "shot", ROOT / (name + ".png"))

    keys = []
    for provider in ("claude", "codex", "codex"):
        p = conversation("preview", provider=provider)["preview"]
        assert p["cwd"] == str(cwd)
        for _ in range(2):
            result = conversation("start", preview=p, confirmed=False)
            assert result["rows"][-1]["bound"], result
        keys.append(p["key"])
    empty_preview = p
    claude, first, empty = keys
    ids = [record(k)[0] for k in keys]
    assert len(set(keys + ids)) == 6
    assert len(list(home.glob("sessions/**/*.jsonl"))) == 2
    show(claude)
    a = show(first)
    b = show(empty)
    assert show(first) == a and show(empty) == b
    assert set(keys) == sidebar_keys()
    assert pin(first)["selector"]["daemon"]["pid"] == pid
    assert pin(empty)["selector"]["thread"] == ids[2]
    if "frame-welcome" in read(APP, "status")["overlays"]:
        output("xdotool", "mousemove", "945", "110", "click", "1")
        until(lambda: not read(APP, "status")["overlays"])
    clone(command, output, read, until)
    command("terminal.pin", terminal=b, pinned=True)
    command("terminal.pin", terminal=a, pinned=True)
    capture("codex-empty")
    detach(empty)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: conversation("open", key=empty), range(2)))
    assert any(r["message"].startswith("Pane selected") for r in results), results
    assert len(read(APP, "ls")["spaces"]) == 4
    assert show(empty) != b
    assert not requests
    # Rig is closed. A native turn must land on the exact bound thread.
    assert show(first) == a
    output("hc", "keys", a, *"first")
    until(lambda: "first" in output("hc", "read", a))
    output("hc", "keys", a, "enter")
    until(lambda: "fixture-confirmed" in output("hc", "read", a))
    rollout, = home.glob(f"sessions/**/*{ids[1]}.jsonl")
    until(lambda: "fixture-confirmed" in rollout.read_text())
    assert requests and all(b"Private note marker" not in body for body in requests)
    capture("codex-mixed")
    detach(empty)
    old = pin(first)
    os.kill(pid, signal.SIGKILL)
    until(lambda: not Path(f"/proc/{pid}").exists())
    until(lambda: first not in sidebar_keys())
    # Replaying a saved Start through the core must leave the daemon down.
    replay = conversation("start", preview=empty_preview, confirmed=False)
    assert "could not verify" in replay["message"] and len(replay["rows"]) == 3, replay
    checked = conversation("check", key=first)
    assert "unavailable" in checked["message"], checked
    original, = home.glob(f"sessions/**/*{ids[2]}.jsonl")
    held = original.rename(ROOT / "held.jsonl")
    # Open must restore the shared listener before checking the missing file.
    assert "unavailable" in conversation("open", key=empty)["message"]
    versions = read("codex", "app-server", "daemon", "version")
    assert versions["appServerVersion"] == versions["managedCodexVersion"], versions
    spaces = {s["id"] for s in read(APP, "ls")["spaces"]}
    for op in ("check", "open", "open", "open"):
        result = conversation(op, key=empty)
        assert "unavailable" in result["message"], result
        assert record(empty) == (ids[2], None)
        assert {s["id"] for s in read(APP, "ls")["spaces"]} == spaces
    held.rename(original)
    assert show(empty)
    assert pin(empty)["selector"]["thread"] == ids[2]
    until(lambda: "Ask Codex" in output("hc", "read", pin(empty)["terminal"]))
    # Reload the same ID independently. The previous pin is still stale.
    other = command("space.new", name="Independent", folder=str(cwd), machine="",
                    argv=["codex", "--remote", "unix://", "resume", ids[1]])["terminal"]
    # Distinguish a delayed client launch from a missing history replay.
    until(lambda: (read("hc", "get", other).get("status") or {}).get("app") == "codex")
    try:
        until(lambda: "fixture-confirmed" in output("hc", "read", other))
    except TimeoutError:
        # Only this closed fixture has a deterministic, non-sensitive transcript.
        print(output("hc", "read", other))
        raise
    assert first not in sidebar_keys()
    assert "unverified" in conversation("open", key=first)["message"]
    assert pin(first) == old
    output("hc", "keys", other, "ctrl+d")
    output("hc", "keys", a, "ctrl+d")
    until(lambda: not Path(f"/proc/{old['pid']}").exists())
    release(first)
    new = show(first)
    assert new != a
    until(lambda: "fixture-confirmed" in output("hc", "read", new))
    assert [record(k)[0] for k in keys] == ids
    assert len(list(home.glob("sessions/**/*.jsonl"))) == 2
    # Let the visible list complete a two-second refresh before the screenshot.
    time.sleep(2.6)
    capture("codex-recovered")
    output("hc", "keys", new, *"/new")
    until(lambda: "/new" in output("hc", "read", new))
    output("hc", "keys", new, "enter")
    until(lambda: not read("hc", "get", new)["title"].startswith(ids[1][:29]))
    show(claude)
    before = read(APP, "status")["focused_pane"]
    assert "unverified" in conversation("open", key=first)["message"]
    assert read(APP, "status")["focused_pane"] == before
    capture("codex-switched")

    # Force just the post-claim write to fail. No client may exec without
    # daemon evidence. A confirmed helper exit allows explicit recovery.
    detach(empty)
    db.executescript("""
        CREATE TRIGGER refuse_evidence BEFORE UPDATE OF pin ON conversations
        WHEN OLD.provider='codex' AND OLD.pin IS NOT NULL AND NEW.pin IS NOT NULL
        BEGIN SELECT RAISE(IGNORE); END;
    """)
    assert "unverified" in conversation("open", key=empty)["message"]
    failed = pin(empty)
    assert "selector" not in failed
    assert not Path(f"/proc/{failed['pid']}").exists()
    db.executescript("DROP TRIGGER refuse_evidence;")
    assert "Attachment ended" in conversation("check", key=empty)["message"]
    assert show(empty) != failed["terminal"]
    db.close()
    print("Mixed native focus, empty recovery, daemon loss and switched thread passed")


def moved():
    """Surviving pins and two first attachments after moving a closed profile."""
    import uuid

    scripted_model()
    config = ROOT / ".claude-test"
    config.mkdir()
    (config / ".claude.json").write_text(json.dumps({"hasCompletedOnboarding": True}))
    output("ccam", "import", config, "--name", "beta", "-y")
    profile = ROOT / "before"
    profile.mkdir()
    database = profile / "pages.sqlite"

    def run(action, **params):
        return request(database=database, op="conversation", page=1, request=dict(action=action, **params))

    def show(key):
        message = run("open", key=key)["message"]
        assert message.startswith("Pane selected"), message
        return read(APP, "status")["focused_pane"]

    request(database=database, op="create", token="root")
    keys = []
    for provider in ("codex", "codex", "claude", "claude"):
        preview = run("preview", provider=provider)["preview"]
        assert run("start", preview=preview)["rows"][-1]["bound"]
        keys.append(preview["key"])
    pane = show(keys[0])
    claude_pane = show(keys[3])
    target = profile.rename(ROOT / "after")
    profile.symlink_to(target)
    database = target / "pages.sqlite"
    marker = target / ".rig-profile.json"
    marker.write_text(json.dumps(dict(version=1, id=str(uuid.uuid4()),
                                      inode=str(target.stat().st_ino), aliases=[str(profile)])))
    marker.chmod(0o600)
    assert show(keys[0]) == pane
    assert "Live session found" in run("check", key=keys[2])["message"]
    panes = [show(k) for k in keys]
    assert panes[3] == claude_pane
    assert len(set(panes)) == 4 and [show(k) for k in keys] == panes
    rows = read("./rig-pages", "--sidebar", database)
    assert {row["key"] for row in rows} == set(keys)
    assert {(r["database"], r["pageId"]) for r in rows} == {(str(database), "1")}
    assert {r["launch"][2] for r in rows} == {str(database), str(profile / "pages.sqlite")}
    for row in rows:
        assert row["launch"] == read("hc", "get", row["terminal"])["argv"][-5:]
    # Exercise an older Claude pin with only the terminal's original argv.
    with sqlite3.connect(database) as db:
        db.execute("UPDATE conversations SET pin=json_remove(pin, '$.binding') WHERE rig=?", (keys[3],))
    assert run("check", key=keys[3])["message"] == "Native terminal verified."
    assert show(keys[3]) == claude_pane
    assert len(read(APP, "ls")["spaces"]) == 4
    print("PASS moved profile with surviving and fresh Codex and Claude attachments")


def isolated(scenario, drift=False, *, imported=False, binary="target/debug/rig-pages", screenshots=None):
    with tempfile.TemporaryDirectory() as directory:
        fixture = Path(directory)
        (fixture / "runtime").mkdir(mode=0o700)
        tools = fixture / ".local/bin"
        tools.mkdir(parents=True)
        for exe in ((APP, "hc") if scenario == "restore" else ("ccam", "claude", APP, "hc")):
            shutil.copy(Path.home() / ".local/bin" / exe, tools / exe)
        if scenario in ("labels", "sidebar"):
            shutil.copy(Path.home() / ".local/bin/codex", tools / "codex")
        mounts = []
        if scenario in ("codex", "restart", "restore", "moved"):
            package = (Path.home() / ".local/bin/codex").resolve().parents[1]
            if not (package / "codex-package.json").is_file() or not (package / "bin/codex").is_file():
                raise SystemExit("Expected standalone Codex package")
            mounts = ["--ro-bind", package, "/package"]
            if drift:
                old = Path.home() / ".codex/packages/app-server-daemon/releases/0.157.1-x86_64-unknown-linux-musl"
                mounts.extend(["--ro-bind", old, "/old"])
            (tools / "codex").symlink_to("/package/bin/codex")
        if scenario in ("sidebar", "codex", "restart"):
            shutil.copytree(Path(__file__).resolve().with_name("sidebar"), fixture / "sidebar")
        shutil.copy(binary, fixture / "rig-pages")
        if scenario in ("codex", "restart", "restore", "moved"):
            shutil.copy(Path(binary).with_name("rig"), fixture / "rig")
        # No fallback. The inner code is passed on stdin only inside bwrap.
        shutil.copy(__file__, fixture / "native.py")
        if scenario == "restart":
            repo = Path(__file__).resolve().parents[1]
            shutil.copy(repo / "deploy/rig-deploy", tools)
            (tools / "rig-pages").symlink_to("rig-deploy")
            for name in ("A", "B"):
                tree = Path(".local/opt/rig/releases") / name
                release = fixture / tree
                for item in ("desktop/profile.cjs", "desktop/core.cjs", "desktop/main.cjs",
                             "desktop/preload.cjs", "desktop/rig.png"):
                    (release / item).parent.mkdir(exist_ok=True, parents=True)
                    shutil.copy(repo / item, release / item)
                (release / "target/desktop").mkdir(parents=True)
                (release / "target/desktop/index.html").touch()
                (release / "target/debug").mkdir()
                for exe in ("rig", "rig-pages"):
                    shutil.copy(fixture / exe, release / "target/debug" / exe)
                dist = "node_modules/electron/dist"
                mounts.extend(["--ro-bind", repo / dist, ROOT / tree / dist])
            (fixture / "rig-pages").unlink()
            (fixture / "rig-pages").symlink_to(".local/opt/rig/releases/A/target/debug/rig-pages")
        if scenario == "restore":
            for release in ("A", "B"):
                tree = Path(".local/opt/rig/releases") / release
                binaries = fixture / tree / "target/debug"
                binaries.mkdir(parents=True)
                for exe in ("rig", "rig-pages"):
                    shutil.copy(fixture / exe, binaries / exe)
                mounts.extend(["--ro-bind", fixture / tree, ROOT / tree])
            shutil.copy(Path(__file__).with_name("restore.py"), fixture / "restore.py")
        module = {"restart": "sidebar.restart", "restore": "restore"}.get(scenario, "native")
        inner = f"""from native import sp, until, Path
from {module} import {scenario}
Path("/tmp/.X11-unix").mkdir(mode=0o700)
display = sp.Popen(["Xvfb", ":91", "-screen", "0", "1280x768x24", "-nolisten", "tcp"])
until(lambda: sp.run(["xdpyinfo"], check=False, capture_output=True, timeout=2).returncode == 0)
{scenario}({"imported=True" if imported else ""})
"""
        if screenshots is not None:
            screenshots.mkdir(mode=0o700)
        try:
            phases = ["launch", "open", "app", "late", "missing"] if scenario == "restore" else [""]
            for phase in phases:
                sp.run(["/usr/bin/bwrap", "--unshare-all", "--die-with-parent",
                        "--ro-bind", "/usr", "/usr", *([] if phase else ["--ro-bind", "/etc", "/etc"]),
                        "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
                        "--symlink", "usr/lib", "/lib64", "--proc", "/proc", "--dev", "/dev",
                        "--tmpfs", "/tmp", "--bind", fixture, ROOT, *mounts, "--chdir", ROOT,
                        "/usr/bin/python3", "-", phase], input=inner, text=True, check=True, timeout=100,
                       env=dict(HOME=str(ROOT), PATH="/fixture/.local/bin:/usr/bin",
                                USER="fixture", SHELL="/bin/bash", DISPLAY=":91",
                                XDG_RUNTIME_DIR="/fixture/runtime", LIBGL_ALWAYS_SOFTWARE="1",
                                __EGL_VENDOR_LIBRARY_FILENAMES="/usr/share/glvnd/egl_vendor.d/50_mesa.json"))
        finally:
            if screenshots is not None:
                for shot in fixture.glob("*.png"):
                    shutil.copy(shot, screenshots)

        if scenario in ("labels", "sidebar", "codex"):
            Path("artifacts").mkdir(exist_ok=True)
            dest = Path(tempfile.mkdtemp(prefix=f"herdr-{scenario}-", dir="artifacts"))
            shots = ["idle", "priority", "by-space", "reattached"]
            if scenario == "sidebar":
                shots.extend(["dark", "git-hover", "narrow", "hover", "pinned", "legacy", "collision", "mixed", "scrolled", "rail", "unavailable"])
            if scenario == "codex":
                shots = ["codex-empty", "codex-mixed", "codex-recovered", "codex-switched"]
            for shot in shots:
                shutil.copy(fixture / (shot + ".png"), dest)
            print(dest)


if __name__ == "__main__":
    if sys.argv[1:] == ["--restore"]:
        isolated("restore")
        isolated("restore", imported=True)
    elif sys.argv[1:] == ["--moved"]:
        isolated("moved")
    elif sys.argv[1:] == ["--labels"]:
        isolated("labels")
    elif sys.argv[1:] == ["--sidebar"]:
        isolated("sidebar")
    elif sys.argv[1:] == ["--codex"]:
        isolated("codex")
    elif len(sys.argv) == 4 and sys.argv[1] == "--restart":
        isolated("restart", binary=sys.argv[2], screenshots=Path(sys.argv[3]))
    elif sys.argv[1:] == ["--codex-drift"]:
        isolated("codex", drift=True)
    elif not sys.argv[1:]:
        isolated("parent_trust")
        isolated("exercise")
    else:
        raise SystemExit("Usage: python3 desktop/native-smoke.py [--restore|--moved|--labels|--sidebar|--codex|--codex-drift|--restart BINARY SHOTS]")
