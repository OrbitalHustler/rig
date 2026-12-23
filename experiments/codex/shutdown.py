"""Q5. Compare stopped turns after draining, a second TERM, a kill or a real reboot."""

import json
import sys
import time
from pathlib import Path

from lab import message, private, seeded, until


def active(lab, client):
    t = seeded(lab, client)
    gate = lab.hold()
    turn = client.call("turn/start", threadId=t, effort="low", **message("wait"))["turn"]["id"]
    until(lab.plan.empty)
    until(lambda: client.turns(t)[-1]["id"] == turn)
    assert client.turns(t)[-1]["status"] == "inProgress"
    return gate, {"thread": t, "turn": turn}


def inspect(client, marker, label):
    t = marker["thread"]
    last = client.turns(t)[-1]
    assert last["id"] == marker["turn"]
    assert t not in client.call("thread/loaded/list")["data"]
    print(label, last["status"], "completedAt", last["completedAt"])


def signals(mode):
    with private() as lab:
        gate, marker = active(lab, lab.start())
        if mode == "kill":
            lab.server.kill()
        else:
            lab.server.terminate()
            time.sleep(0.35)
            assert lab.server.poll() is None
            if mode == "drain":
                gate.set()
            else:
                lab.server.terminate()
        code = lab.server.wait(5)
        assert code == (-9 if mode == "kill" else 0)
        gate.set()
        lab.stop()
        inspect(lab.start(), marker, mode)


def reboot():
    # Only the user reboots. A second run reads the same private home.
    root = Path(__file__).resolve().parents[2] / "artifacts" / "codex-reboot"
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    path = root / "trial.json"
    if path.exists():
        marker = json.loads(path.read_text())
        if marker["boot"] == boot:
            raise SystemExit("Still on the same boot. No new sample.")
        with private(root) as lab:
            inspect(lab.start(), marker, "reboot")
        return
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with private(root) as lab:
        gate, marker = active(lab, lab.start())
        path.write_text(json.dumps(dict(marker, boot=boot)))
        print("READY. Restart normally within 45 seconds. Then repeat this command.", flush=True)
        time.sleep(55)
        path.rename(root / "expired.json")
        gate.set()
        raise SystemExit("Expired without reboot.")


if __name__ == "__main__":
    if sys.argv[1:] == ["reboot"]:
        reboot()
    elif not sys.argv[1:]:
        for mode in ("drain", "two signals", "kill"):
            for _ in range(3):
                signals(mode)
    else:
        raise SystemExit("Expected no arguments or reboot")
