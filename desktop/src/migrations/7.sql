CREATE TABLE IF NOT EXISTS conversation_names (
    rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
    name TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS delegations (
    coordinator TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
    worker TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
    client TEXT NOT NULL,
    PRIMARY KEY(coordinator, worker)
) STRICT;

CREATE TABLE IF NOT EXISTS codex_imports (
    rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS journal (
    rig TEXT NOT NULL REFERENCES conversations(rig),
    thread TEXT NOT NULL,
    start INTEGER NOT NULL,
    stop INTEGER NOT NULL,
    first_turn_id TEXT NOT NULL,
    last_turn_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    body TEXT,
    PRIMARY KEY(rig,stop)
) STRICT;

CREATE TABLE IF NOT EXISTS journal_pages (
    page INTEGER NOT NULL REFERENCES pages(id),
    rig TEXT NOT NULL,
    stop INTEGER NOT NULL,
    PRIMARY KEY(page,rig,stop),
    FOREIGN KEY(rig,stop) REFERENCES journal(rig,stop)
) STRICT;

CREATE INDEX IF NOT EXISTS journal_destinations ON journal_pages(rig,stop);

CREATE TABLE IF NOT EXISTS journal_auto(
    rig TEXT PRIMARY KEY REFERENCES conversations(rig),
    binding TEXT NOT NULL,version TEXT NOT NULL,enabled INTEGER NOT NULL,
    attempt TEXT
) STRICT;

ALTER TABLE pages ADD COLUMN revision INTEGER NOT NULL DEFAULT {revision}
    CHECK(revision BETWEEN 1 AND 9007199254740991);

CREATE TABLE versions(id INTEGER PRIMARY KEY CHECK(id=1),
    sequence INTEGER NOT NULL CHECK(sequence<=9007199254740991),
    topology INTEGER NOT NULL CHECK(topology<=9007199254740991)) STRICT;
INSERT INTO versions VALUES(1,0,{topology});

CREATE TRIGGER page_insert AFTER INSERT ON pages BEGIN
   UPDATE versions SET sequence=sequence+1,topology=topology+1;
END;

CREATE TRIGGER page_move AFTER UPDATE OF parent_id,position,deleted ON pages BEGIN
   UPDATE versions SET sequence=sequence+1,topology=topology+1;
END;

CREATE TRIGGER page_edit AFTER UPDATE OF title,body ON pages
WHEN old.title!=new.title OR old.body!=new.body BEGIN
   UPDATE pages SET revision=revision+1 WHERE id=new.id;
   UPDATE versions SET sequence=sequence+1;
END;
