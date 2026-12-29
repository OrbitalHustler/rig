"""Private, single-process HTTP service shared by the two examples."""

import asyncio
import fcntl
import json
import os
import socket
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Annotated
from uuid import UUID

import uvicorn
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse, StreamingResponse


class Store:
    def __init__(self, db, initial, change):
        self.db = db
        # Changes mutate nested values. Decode a fresh snapshot even at
        # revision zero so a rollback cannot leak edits into the next save.
        self.initial_json = json.dumps({"revision": 0, **initial})
        self.change = change
        db.execute("PRAGMA synchronous=EXTRA")
        db.execute("""
            CREATE TABLE IF NOT EXISTS edits (
                revision INTEGER PRIMARY KEY,
                key TEXT UNIQUE NOT NULL,
                request TEXT NOT NULL,
                result TEXT NOT NULL
            )
        """)

    def state(self):
        row = self.db.execute(
            "SELECT result FROM edits ORDER BY revision DESC LIMIT 1"
        ).fetchone()
        return json.loads(row[0] if row else self.initial_json)

    def apply(self, key, expected, command):
        # The latest receipt is also the current state. Never infer an outcome
        # from matching state, or reject a retry on the basis of a later edit.
        request = json.dumps([expected, command], sort_keys=True)
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            row = self.db.execute(
                "SELECT request, result FROM edits WHERE key = ?", (key,)
            ).fetchone()
            if row:
                if request != row[0]:
                    raise HTTPException(
                        409, "That key already identifies a different edit."
                    )
                return json.loads(row[1]), False
            state = self.state()
            if expected != etag(state):
                raise HTTPException(412, "Another view changed the app.")
            revision = state["revision"] + 1
            result = {"revision": revision, **self.change(state, **command)}
            self.db.execute(
                "INSERT INTO edits VALUES (?, ?, ?, ?)",
                (revision, key, request, json.dumps(result)),
            )
        return result, True


def etag(state):
    return f'"{state["revision"]}"'


def response(state):
    return JSONResponse(state, headers={"ETag": etag(state)})


def application(store):
    app = FastAPI()
    # All handlers run on one event loop. No await between the commit and
    # signaling. A slow subscriber needs only the most recent revision.
    changed = asyncio.Event()

    @app.get("/api/health")
    async def health():
        store.state()
        return {"ok": True}

    @app.get("/api/state")
    async def read():
        return response(store.state())

    @app.post("/api/command")
    async def write(
        command: dict,
        if_match: Annotated[str | None, Header()] = None,
        idempotency_key: Annotated[UUID | None, Header()] = None,
    ):
        nonlocal changed
        if if_match is None or idempotency_key is None:
            raise HTTPException(428, "Provide a revision and command key.")
        result, committed = store.apply(str(idempotency_key), if_match, command)
        if committed:
            changed.set()
            changed = asyncio.Event()
        return response(result)

    @app.get("/api/events")
    async def events():
        async def revisions():
            while True:
                next_change = changed
                yield f"data: {store.state()['revision']}\n\n"
                while not next_change.is_set():
                    try:
                        await asyncio.wait_for(next_change.wait(), 15)
                    except TimeoutError:
                        yield "event: heartbeat\ndata: ping\n\n"

        return StreamingResponse(revisions(), media_type="text/event-stream")

    @app.exception_handler(sqlite3.Error)
    async def unavailable(_request, _error):
        return JSONResponse({"detail": "App storage unavailable."}, status_code=503)

    return app


async def run(app):
    server = uvicorn.Server(
        uvicorn.Config(
            app, access_log=False, log_level="warning", timeout_graceful_shutdown=1
        )
    )
    loop = asyncio.get_running_loop()

    def parent_pipe():
        if not os.read(0, 1):
            loop.remove_reader(0)
            server.should_exit = True

    loop.add_reader(0, parent_pipe)
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(os.environ["RIG_APP_SOCKET"])
        await server.serve(sockets=[listener])


def serve(initial, change):
    os.umask(0o077)
    data = Path(os.environ["RIG_APP_DATA"])
    lock = os.open(data, os.O_DIRECTORY)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("App data is in use.") from None
        with closing(sqlite3.connect(data / "app.sqlite")) as db:
            asyncio.run(run(application(Store(db, initial, change))))
    finally:
        os.close(lock)
