"""Cold boots of one disposable profile, each in a fresh namespace via native-smoke.py."""

import json
import os
import signal
import sqlite3
import sys
import time
from pathlib import Path

from native import APP, DB, ROOT, conversation, output, read, page_command, scripted_model, sp, start_core, stop_core, until


def link_fork(home, cwd):
    # Seed a same-named pair outside Rig through a separate native server.
    cwd.mkdir()
    with sp.Popen(["codex", "app-server"], stdin=sp.PIPE, stdout=sp.PIPE, text=True) as client:
        def call(method, **params):
            print(json.dumps(dict(id=1, method=method, params=params)), file=client.stdin, flush=True)
            for line in client.stdout:
                msg = json.loads(line)
                if msg.get("id") == 1:
                    assert "result" in msg, msg
                    return msg["result"]
            raise AssertionError(method)

        try:
            call("initialize", clientInfo={"name": "fixture", "version": "1"})
            source = call("thread/start", cwd=str(ROOT))["thread"]
            call("thread/name/set", threadId=source["id"], name="Plan")
            fork = call("thread/fork", threadId=source["id"], cwd=str(cwd))["thread"]
            assert fork["forkedFromId"] == source["id"] != fork["id"]
            call("thread/name/set", threadId=fork["id"], name="Plan")
        finally:
            client.kill()
    (ROOT / "source").write_text(source["path"])
    selection = dict(root=str(home), id=fork["id"], cwd=str(cwd))
    linked = conversation("link", selection=selection)
    assert linked["rows"][0]["imported"], linked
    return linked["rows"][0]["key"], fork["id"]


def restore(imported=False):
    phase = sys.argv[1]
    origin, alternate = ("B", "A") if imported else ("A", "B")

    core = None

    def select(release):
        nonlocal core
        if core:
            stop_core(core)
        # The saved terminal uses the installed dispatcher on each fresh boot.
        (ROOT / ".local/opt/rig/active").write_text(release + "\n")
        os.chdir(ROOT / ".local/opt/rig/releases" / release / "target/debug")
        assert os.statvfs(".").f_flag & os.ST_RDONLY
        core = start_core()

    select(origin if phase == "launch" else alternate)
    print("linked fork" if imported else "managed", phase, output("hc", "--version"), output(APP, "--version"), output("codex", "--version"), flush=True)
    home, requests = scripted_model(lambda body: "reply-switched" if b"switched" in body else "reply-" + phase)
    snapshot = ROOT / "previous"
    gate = ROOT / "blocked"

    def command(action, **args):
        return read(APP, "do", action, json.dumps(args))

    def start_app():
        sp.Popen([APP], stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        until(lambda: sp.run([APP, "ls"], capture_output=True, timeout=2).returncode == 0)

    external = ROOT / "external project"
    if phase in ("launch", "open", "missing"):
        output("codex", "app-server", "daemon", "start")
    if phase == "launch":
        page_command("create")
        if imported:
            key, original = link_fork(home, external)
        else:
            preview = conversation("preview", provider="codex")["preview"]
            key = preview["key"]
            assert conversation("start", preview=preview, confirmed=False)["rows"][0]["bound"]
    else:
        key, original, old, spaces = json.loads(snapshot.read_text())

    cwd = external if imported else ROOT / "conversations" / key
    db = sqlite3.connect(DB)
    source = Path((ROOT / "source").read_text()) if imported else None

    def other_rollouts():
        if source:
            assert "prompt-" not in source.read_text() and "switched" not in source.read_text()
        return [p for p in home.glob("sessions/**/*.jsonl") if p != source]

    def record():
        return db.execute("SELECT session,pin FROM conversations WHERE rig=?", (key,)).fetchone()

    def show():
        message = conversation("open", key=key)["message"]
        assert message.startswith("Pane selected"), message
        assert ("restored the original Codex conversation" in message) == (phase in ("open", "app")), message

    def screen():
        return output("hc", "read", terminal)

    def clients():
        ending = b"--remote\0unix://\0resume\0" + thread.encode() + b"\0"
        result = []
        for path in Path("/proc").glob("[0-9]*/cmdline"):
            try:
                if path.read_bytes().endswith(ending):
                    result.append(int(path.parent.name))
            except (ProcessLookupError, FileNotFoundError):
                pass
        return result

    def park(pin):
        spaces = [s["id"] for s in read(APP, "ls")["spaces"]]
        snapshot.write_text(json.dumps([key, thread, pin, spaces]))
        command("window.close")
        until(lambda: sp.run([APP, "ls"], capture_output=True, timeout=2).returncode != 0)
        if phase != "app":
            assert read("hc", "server", "stop")["stopped"]
        # Otherwise destroy Core with the namespace to exercise sudden loss.

    if phase == "manager":
        thread, terminal = original, old["terminal"]
        start_app()
        until(lambda: "systemd user manager" in screen())
        assert "Caused by" not in screen() and not clients() and not requests
        assert record()[0] == original and len(other_rollouts()) == 2
        output("codex", "app-server", "daemon", "start")
        assert "Attachment ended" in conversation("open", key=key)["message"]
        show()
        park(json.loads(record()[1]))
        print("Missing user manager explained, original thread recovered")
        return

    if phase == "missing":
        thread = original
        terminal = old["terminal"]
        rollout, = home.glob(f"sessions/**/*{thread}.jsonl")
        rollout.rename(ROOT / "held")
        start_app()
        until(lambda: "could not verify" in screen())
        assert not clients() and not requests and record()[0] == original
        assert "unavailable" in conversation("open", key=key)["message"]
        assert [s["id"] for s in read(APP, "ls")["spaces"]] == spaces
        assert len(other_rollouts()) == 1
        print("Missing original refused without launching a substitute")
        return

    if phase == "late":
        # Hold Core's real recovery shell before the helper can claim.
        terminal = old["terminal"]
        nonce, = db.execute("SELECT nonce FROM conversations WHERE rig=?", (key,)).fetchone()
        expired = (ROOT / "expired").read_text()
        (ROOT / ".bashrc").write_text(
            f'if test "$HC_TERMINAL_ID" = "{terminal}"; then '
            f'/fixture/rig-core --restore-codex {DB} {key} {nonce} {expired} || touch ~/rejected; '
            'touch ~/blocked; while test -f ~/blocked; do sleep .05; done; fi\n'
        )
        start_app()
        until(gate.exists)
        thread, data = record()
        assert json.loads(data) == old
        assert (ROOT / "rejected").exists()
        # Correct credentials in another real tty, including a forged address.
        copied = ["/fixture/rig-core", "--restore-codex", str(DB), key, nonce, old["ticket"]]
        for env in ([], ["env", "HC_TERMINAL_ID=" + terminal]):
            wrong = command("space.new", machine="", folder=str(cwd), argv=env + copied)["terminal"]
            until(lambda: "could not verify" in output("hc", "read", wrong))
            assert record() == (original, data) and not clients()
        output("codex", "app-server", "daemon", "start")
        assert "Attachment ended" in conversation("check", key=key)["message"]
        assert record()[1] == data
        assert "Attachment ended" in conversation("open", key=key)["message"]
        assert record() == (original, None)
        (ROOT / ".bashrc").unlink()
        show()
        winner = json.loads(record()[1])
        gate.unlink()
        until(lambda: screen().count("could not verify") == 2)
        assert winner["terminal"] != old["terminal"] and clients() == [winner["pid"]]
        show()
        park(winner)
        print("Revoked late restore, one replacement client")
        return

    if phase == "app":
        # Block the daemon handshake until the helper has claimed the pin.
        # Then hold a competing writer through the mandatory second write.
        thread = original
        daemon = read("codex", "app-server", "daemon", "start")["pid"]
        os.kill(daemon, signal.SIGSTOP)
        start_app()
        until(lambda: json.loads(record()[1]) != old)
        helper = json.loads(record()[1])["pid"]
        db.execute("BEGIN IMMEDIATE")
        os.kill(daemon, signal.SIGCONT)
        try:
            # The helper awaits its receipt. Only Core backs off on SQLite.
            tasks = Path(f"/proc/{core.pid}/task")
            def waiting():
                for channel in tasks.glob("*/wchan"):
                    try:
                        if "nanosleep" in channel.read_text():
                            return True
                    except FileNotFoundError:
                        continue
                return False
            until(waiting)
        finally:
            db.rollback()
        until(lambda: clients() == [helper])
        until(lambda: "reply-launch" in output("hc", "read", old["terminal"]))
    show()
    thread, data = record()
    pin = json.loads(data)
    if imported:
        assert thread == original and pin["selector"]["thread"] == original
    assert Path(f"/proc/{pin['pid']}/cwd").resolve(strict=True) == cwd
    terminal = pin["terminal"]
    ready = time.monotonic()
    info = read("hc", "get", terminal)
    assert info["keep"] and info["created_ms"] == pin["created"]
    if phase == "launch":
        other = command("space.new", machine="", folder="/fixture", argv=["/bin/bash"])["terminal"]
        spaces = [space["id"] for space in read(APP, "ls")["spaces"]]
        assert len(spaces) == 2
        (ROOT / "other").write_text(other)
    else:
        other = (ROOT / "other").read_text()
        assert thread == original and terminal == old["terminal"] and pin["created"] == old["created"]
        assert pin["restored"] and pin["ticket"] != old["ticket"] and pin["start"] != old["start"]
        assert pin["selector"]["daemon"] != old["selector"]["daemon"]
        if phase == "open":
            (ROOT / "expired").write_text(old["ticket"])
        until(lambda: "reply-launch" in screen())
        assert "Native thread switches" in conversation("check", key=key)["message"]
        assert "reply-switched" not in screen()
    assert not requests and clients() == [pin["pid"]]
    assert read("codex", "app-server", "daemon", "version")["appServerVersion"] == "0.179.0"

    def focus_other():
        command("pane.focus", terminal=other)
        return read(APP, "status")["focused_pane"]

    pane, = [t["pane"] for s in read(APP, "ls")["spaces"] for tab in s["tabs"]
             for t in tab["terminals"] if t["terminal"] == terminal]

    def unchanged():
        assert [s["id"] for s in read(APP, "ls")["spaces"]] == spaces
        assert record() == (thread, data) and clients() == [pin["pid"]]

    for release in ((origin, alternate, origin) if phase == "launch" else (alternate,)):
        select(release)
        before = focus_other()
        if phase == "launch":
            message = conversation("check", key=key)["message"]
            assert message == "Native terminal verified.", (release, message)
            assert read(APP, "status")["focused_pane"] == before
            unchanged()
        show()
        assert read(APP, "status")["focused_pane"] == pane != before
        unchanged()

    if phase == "launch":
        select(alternate)

    def send(text):
        output("hc", "keys", terminal, *text)
        until(lambda: text in screen())
        output("hc", "keys", terminal, "enter")

    rollout, = home.glob(f"sessions/**/*{thread}.jsonl")
    send("prompt-" + phase)
    until(lambda: "reply-" + phase in rollout.read_text())
    if phase == "launch":
        send("/new")
        until(lambda: not read("hc", "get", terminal)["title"].startswith(thread[:29]))
        send("switched")
        until(lambda: "reply-switched" in screen())
        before = focus_other()
        assert "unverified" in conversation("open", key=key)["message"]
        assert read(APP, "status")["focused_pane"] == before
        unchanged()
    else:
        # Core deliberately suppresses a second recovery after rapid loss (<10 s).
        time.sleep(max(0, ready + 10.1 - time.monotonic()))
    assert "switched" not in rollout.read_text()
    switched, = [p for p in other_rollouts() if p != rollout]
    assert "switched" in switched.read_text() and "prompt-" not in switched.read_text()
    park(pin)
    print("Original thread and focus verified", phase)
