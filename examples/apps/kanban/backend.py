import sys

sys.dont_write_bytecode = True
from server import serve


def change(state, column, *, name=None, **placement):
    if name is not None:
        state["names"][column] = name
    else:
        move(state["columns"], column, **placement)
    return {"columns": state["columns"], "names": state["names"]}


def move(columns, column, id, before, unplaced):
    # Keep absent IDs in place. Rig alone decides which IDs are visible.
    columns["unsorted"].extend(unplaced)
    for ids in columns.values():
        if id in ids:
            ids.remove(id)
    target = columns[column]
    if before is None:
        target.append(id)
    else:
        target.insert(target.index(before), id)


if __name__ == "__main__":
    serve({"columns": {"unsorted": [], "active": [], "done": []}, "names": {}}, change)
