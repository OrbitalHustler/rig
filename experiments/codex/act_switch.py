"""Count actual writes and kill a disposable Core at each handoff.
Run with --prepare first, then build the isolated copy in artifacts/act-cut.
No instrumentation is compiled into the application.
"""

import contextlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

from lab import private, seeded, until, users, message

tree = Path("artifacts/act-cut").resolve()
points = ("before", "claimed", "written", "receipt", "saved")


def prepare():
    tree.mkdir(parents=True, exist_ok=True)
    for name in ("src", "desktop/src", "rules/src"):
        shutil.copytree(name, tree / name, dirs_exist_ok=True)
    for name in (
        "Cargo.toml",
        "Cargo.lock",
        "desktop/Cargo.toml",
        "desktop/rig.png",
        "rules/Cargo.toml",
    ):
        shutil.copy(name, tree / name)

    def inject(file, anchor, text, before=False):
        path = tree / "desktop/src/conversations" / file
        s = path.read_text()
        assert s.count(anchor) == 1, anchor
        path.write_text(s.replace(anchor, text + anchor if before else anchor + text))

    lane = "codex/messaging/act/lane.rs"
    inject(lane, "use super::*;", "use crate::conversations::codex::cut;")
    inject(lane, "before()?;", 'cut("before");')
    inject(lane, "let proof = s.submit(permit);", 'cut("claimed");', True)
    inject(lane, "let proof = s.submit(permit);", 'cut("receipt");')
    inject(lane, "Ok(receipt)", 'cut("saved");', True)
    with (tree / "desktop/src/conversations/codex.rs").open("a") as file:
        file.write("""
fn cut(point:&str){
    let marker=std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join("arm");
    if std::fs::read_to_string(&marker).as_deref().ok()==Some(point){
        std::fs::remove_file(&marker).unwrap();
        let hold=marker.with_file_name("hold");
        if hold.exists(){
            while hold.exists(){std::thread::sleep(std::time::Duration::from_millis(5));}
        }else{unsafe {libc::raise(libc::SIGKILL);}}
    }
}
""")
    inject(
        "codex.rs",
        "self.socket.send(Message::text(request.to_string())).await?;",
        """
        if matches!(method,"thread/queue/add"|"turn/start"|"turn/steer"){
            use std::io::Write;
            let dir=std::path::PathBuf::from(std::env::var_os("HOME").unwrap());
            writeln!(std::fs::OpenOptions::new().create(true).append(true).open(dir.join("writes"))?,
                "{}",params["clientUserMessageId"].as_str().unwrap()).unwrap();
            cut("written");
        }
""",
    )
    return


if "--prepare" in sys.argv:
    prepare()
    sys.exit()

os.environ["CARGO_TARGET_DIR"] = str(tree / "target")
sys.path.insert(0, str(Path("tests/wake").resolve()))
from list import Listing, KEY


class Fixture(Listing):
    @contextlib.contextmanager
    def core(self, *args):
        finished = False
        try:
            with super().core(*args) as pid:
                yield pid
                finished = True
        except AssertionError:
            if not finished or not self.dead or (self.root / "arm").exists():
                raise
        finally:
            self.dead = False


def test(f, caller):
    with private(f.root) as lab:
        (f.root / ".codex").symlink_to(lab.home)
        control = lab.home / "app-server-control"
        control.mkdir(exist_ok=True)
        (control / "app-server-control.sock").symlink_to(lab.socket)
        lab.cwd = f.root / "nodes/1"
        lab.cwd.mkdir(parents=True)
        c = lab.start()
        t = seeded(lab, c)
        worker = str(uuid.uuid4())
        w = seeded(lab, c)
        f.populate()
        with f.writer as db:
            db.execute(
                "UPDATE conversations SET cwd='nodes/1',root=?,session=? WHERE rig=?",
                (str(lab.home), t, KEY),
            )
            db.execute(
                "INSERT INTO conversations(rig,cwd,root,session,account,provider) VALUES(?,'nodes/1',?,?,'','codex')",
                (worker, str(lab.home), w),
            )

        rig = f.root / "release/target/debug/rig"

        def cli(*args):
            if hold.exists():
                with subprocess.Popen(
                    [rig, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=f.env
                ) as child:
                    child.stdin.write(b"sample")
                    child.stdin.close()
                    try:
                        until(lambda: not arm.exists(), 5)
                    finally:
                        child.kill()
                        child.wait()
                        hold.unlink()
                    return child
            return subprocess.run(
                [rig, *args], input=b"sample", env=f.env, timeout=9, capture_output=True
            )

        def writes():
            p = f.root / "writes"
            return p.read_text().splitlines() if p.exists() else []

        def count(client):
            return sum(u.get("clientId") == client for turn in c.turns(t) for u in users(turn))

        def act(kind, **args):
            return f.page("act", peer, rig=KEY, request=dict(kind=kind, **args))["value"]

        arm = f.root / "arm"
        hold = f.root / "hold"
        for source in ["window", "send", "wake"]:
            for point in points:
                client = str(uuid.uuid4())
                task = str(uuid.uuid4())
                if source == "wake":
                    c.call("turn/start", threadId=w, **message("task", task))
                    c.wait("turn/completed", w)
                with f.window() as peer:
                    until(
                        lambda: (
                            act("read")["snapshot"]["current"]
                            and f.page("act", peer, rig=worker, request=dict(kind="read"))["value"][
                                "snapshot"
                            ]["current"]
                        ),
                        10,
                    )
                    if source == "window":
                        assert act("edit", text="sample")["outcome"] == "applied"
                    f.dead = not caller
                    if caller:
                        hold.touch()
                    arm.write_text(point)
                    if source == "window":
                        f.send_window(
                            peer,
                            2,
                            "act",
                            rig=KEY,
                            request=dict(kind="send", client=client, text="sample", mode="Later"),
                        )
                        until(lambda: not arm.exists(), 5)
                        if caller:
                            peer.close()
                            hold.unlink()
                    elif source == "send":
                        result = cli("conversation", "send", KEY, *f.args, "--client-id", client)
                        assert result.returncode == (-signal.SIGKILL if caller else 2), (
                            result.stdout
                        )
                    else:
                        result = cli(
                            "wake",
                            worker,
                            "--client-id",
                            task,
                            "--coordinator",
                            KEY,
                            *f.args,
                            "--timeout",
                            "4",
                        )
                        assert not arm.exists(), result.stdout
                        claim = json.loads((f.root / f".wake-{worker}-{task}.json").read_text())
                        client = claim["clientId"]
                    if caller:
                        until(lambda: count(client) == 1, 8)
                expected = int(caller or point in ("written", "receipt", "saved"))
                assert writes().count(client) == expected, (source, point, writes())
                if expected:
                    until(lambda: count(client), 8)
                with f.window() as peer:
                    until(
                        lambda: (
                            act("read")["snapshot"]["current"]
                            and f.page("act", peer, rig=worker, request=dict(kind="read"))["value"][
                                "snapshot"
                            ]["current"]
                        ),
                        10,
                    )
                    if caller or point != "before":
                        until(
                            lambda: all(
                                a["state"] != "sending" for a in act("read")["snapshot"]["attempts"]
                            ),
                            10,
                        )
                    if source == "wake":
                        result = cli("wake", "reconcile", worker, "--client-id", task, *f.args)
                        assert result.returncode in (0, 2), result.stdout
                    if caller or point != "before":
                        if source == "send":
                            result = cli(
                                "conversation", "send", KEY, *f.args, "--client-id", client
                            )
                            assert result.returncode == (0 if caller or point == "saved" else 2), (
                                result.stdout
                            )
                        if source == "window":
                            assert (
                                act("send", client=client, text="sample", mode="Later")["outcome"]
                                == "applied"
                            )
                    elif source == "window":
                        assert act("read")["snapshot"]["draft"] == "sample"
                row = db.execute("SELECT request FROM attempt WHERE client=?", (client,)).fetchone()
                assert bool(row) == (caller or point != "before")
                if row:
                    assert json.loads(row[0])["text"].startswith(
                        "RIGwake" if source == "wake" else "sample"
                    )
                assert count(client) == writes().count(client) == expected
                print(
                    "caller" if caller else "Core",
                    source,
                    point,
                    expected,
                    "write(s) and message(s)",
                    flush=True,
                )


tempfile.tempdir = str(Path.cwd())
for caller in (False, True):
    fixture = Fixture()
    fixture.dead = False
    try:
        fixture.setUp()
        test(fixture, caller)
    finally:
        fixture.doCleanups()
