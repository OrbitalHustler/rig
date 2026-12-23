"""Q7. Can a sandbox exchange files and commit in a linked Git worktree without approval?"""

import json
import subprocess

from lab import message, private, until

# This command runs inside Codex's normal workspace-write sandbox.
EXCHANGE = """
import pathlib, time
p = pathlib.Path("request.tmp")
p.write_text('{"id":1}')
p.rename("request")
for _ in range(300):
    if pathlib.Path("answer").exists():
        assert pathlib.Path("answer").read_text() == "ok"
        break
    time.sleep(.01)
else:
    raise TimeoutError()
"""


def trial(mode):
    with private() as lab:

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=lab.root, env=lab.env, text=True).strip()

        repo = lab.root / "main"
        work = lab.root / "worker"
        git("init", "-qb", "main", repo)
        git("-C", repo, "config", "user.name", "Fixture")
        git("-C", repo, "config", "user.email", "fixture@example.invalid")
        git("-C", repo, "commit", "-qm", "seed", "--allow-empty")
        branch = ["--detach"] if mode == "detached" else ["-b", "worker/task"]
        git("-C", repo, "worktree", "add", "-q", *branch, work)
        (lab.cwd / "project").symlink_to(work)
        (lab.cwd / "ask.py").write_text(EXCHANGE)
        roots = {
            "index": "worktrees/worker",
            "objects": "objects",
            "branch": "refs/heads/worker",
            "log": "logs/refs/heads/worker",
        }
        if mode == "detached":
            del roots["branch"], roots["log"]
        elif mode == "ordinary":
            roots.clear()
        elif mode.startswith("without-"):
            del roots[mode.removeprefix("without-")]
        writable = [str(repo / ".git" / p) for p in roots.values()]
        c = lab.start()
        t = c.start(
            cwd=str(lab.cwd),
            sandbox="workspace-write",
            approvalPolicy="on-request",
            approvalsReviewer="user",
            runtimeWorkspaceRoots=[str(lab.cwd), str(work)],
            config={
                "sandbox_workspace_write.writable_roots": writable,
                "sandbox_workspace_write.exclude_slash_tmp": True,
                "sandbox_workspace_write.exclude_tmpdir_env_var": True,
            },
        )
        c.call("thread/name/set", threadId=t, name="fixture")
        lab.plan.put(
            {
                "cmd": "python3 ask.py && cd project && printf yes > proof && git add proof && git commit -qm test"
            }
        )
        c.call("turn/start", threadId=t, effort="low", **message("request and commit"))
        until((lab.cwd / "request").exists)
        assert json.loads((lab.cwd / "request").read_text()) == {"id": 1}
        (lab.root / "reply").write_text("ok")
        (lab.root / "reply").rename(lab.cwd / "answer")
        c.wait("turn/completed", t)
        assert not any("id" in e for e in c.events)
        (item,) = [
            e["params"]["item"]
            for e in c.events
            if e["method"] == "item/completed" and e["params"]["item"]["type"] == "commandExecution"
        ]
        assert (work / "proof").read_text() == "yes"
        success = git("-C", work, "log", "-1", "--format=%s") == "test"
        assert success == (item["exitCode"] == 0) == (mode in ("scoped", "detached"))
        if success:
            assert git("-C", work, "show", "HEAD:proof") == "yes"
            assert git("-C", work, "reflog", "-1", "--format=%s") == "test"
            assert git("-C", repo, "log", "-1", "--format=%s") == "seed"
            git("-C", work, "fsck", "--strict")
        print(
            mode,
            "commit" if success else "blocked",
            "packed-refs warning",
            "packed-refs.lock" in (item["aggregatedOutput"] or ""),
        )


for scenario in (
    "ordinary",
    "without-index",
    "without-objects",
    "without-branch",
    "without-log",
    "detached",
    "scoped",
):
    trial(scenario)
