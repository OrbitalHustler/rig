"""Disposable Linux deployer fixture. One exchange with a known Electron child."""

import json
import os
import socket
import struct
import sys
import uuid

profile, pid, payload = sys.argv[1:]
request = json.loads(payload)
request["nonce"] = uuid.uuid4().hex
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(5)
    os.chdir(profile + "/.control")
    client.connect("desktop.sock")
    peer, uid, _ = struct.unpack("3i", client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    assert (peer, uid) == (int(pid), os.getuid())
    client.sendall(json.dumps(request).encode())
    client.shutdown(socket.SHUT_WR)
    with client.makefile("rb") as stream:
        data = stream.read(65537)
    if not data:
        print("null")
        sys.exit()
    assert len(data) <= 65536
    reply = json.loads(data)
    assert request.items() <= reply.items() and reply["pid"] == peer
    assert str(uuid.UUID(reply["instance"])) == reply["instance"]
    print(json.dumps(reply))
