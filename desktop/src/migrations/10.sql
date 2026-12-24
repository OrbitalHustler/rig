-- Missing row: the first read settles historical endings. An empty row is a
-- managed conversation enrolled at launch, before its first possible reply.
CREATE TABLE see (
    rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
    turn TEXT,
    phase TEXT,
    goal TEXT,
    baseline TEXT,
    done TEXT,
    done_at INTEGER,
    started INTEGER,
    line TEXT
) STRICT;

-- A revision covers one committed observation or click. Two revisions can
-- have the same turn and timestamp. Only the latest row keeps an excerpt.
CREATE TABLE see_history (
    id INTEGER PRIMARY KEY,
    rig TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    cause TEXT NOT NULL,
    before TEXT,
    events TEXT NOT NULL
) STRICT;

CREATE INDEX see_revisions ON see_history(rig,id);
