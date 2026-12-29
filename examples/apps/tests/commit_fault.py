"""Start the real backend, intercepting only its first edit commit."""

import os
import runpy
import signal
import sqlite3
import sys

connect = sqlite3.connect


def inject(*args, **kwargs):
    db = connect(*args, **kwargs)

    def authorize(action, operation, *_):
        if action == sqlite3.SQLITE_TRANSACTION and operation == "COMMIT":
            db.set_authorizer(None)
            if sys.argv[1] == "kill":
                os.kill(os.getpid(), signal.SIGKILL)
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    db.set_authorizer(authorize)
    return db


sqlite3.connect = inject
sys.path.insert(0, os.getcwd())
runpy.run_path("backend.py", run_name="__main__")
