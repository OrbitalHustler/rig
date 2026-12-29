import sys
from typing import Literal

sys.dont_write_bytecode = True
from server import serve


def change(state, delta: Literal[-1, 1]):
    return {"count": state["count"] + delta}


if __name__ == "__main__":
    serve({"count": 0}, change)
