-- Applied by the isolated Act tests only until See and the import land.
CREATE TABLE draft (
    rig TEXT PRIMARY KEY REFERENCES conversations(rig),
    revision INTEGER NOT NULL,
    text TEXT NOT NULL
) STRICT;

-- request is the original typed Send, including actor, mode, view and words.
-- Confirmation survives both queue disappearance and later Read evidence.
CREATE TABLE attempt (
    id INTEGER PRIMARY KEY,
    client TEXT UNIQUE NOT NULL,
    rig TEXT NOT NULL REFERENCES conversations(rig),
    binding TEXT NOT NULL,
    request TEXT NOT NULL,
    created INTEGER NOT NULL,
    retry_of INTEGER UNIQUE REFERENCES attempt(id),
    evidence TEXT NOT NULL CHECK(evidence IN ('pending','unknown','queued','read','refused')),
    queue TEXT,
    confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1)),
    conflict TEXT,
    read_turn TEXT,
    item TEXT,
    removal TEXT CHECK(removal IN ('requested','deleted')),
    diagnostic TEXT,
    CHECK((evidence='read')=(read_turn IS NOT NULL AND item IS NOT NULL))
) STRICT;
CREATE INDEX unresolved ON attempt(rig,id)
    WHERE evidence IN ('pending','unknown','queued') AND removal IS NOT 'deleted';

CREATE TABLE approval (
    key TEXT PRIMARY KEY,
    rig TEXT NOT NULL REFERENCES conversations(rig),
    binding TEXT NOT NULL,
    daemon TEXT NOT NULL,
    request TEXT NOT NULL,
    choice TEXT CHECK(choice IN ('accept','decline')),
    decided INTEGER,
    resolved INTEGER,
    UNIQUE(rig,binding,daemon,request)
) STRICT;
