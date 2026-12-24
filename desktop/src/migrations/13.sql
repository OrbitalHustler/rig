-- A conversation number and its binding are immutable in this profile.
-- A stop is a result someone can see, including Done on a held turn.
CREATE TABLE team_stop (
    id INTEGER PRIMARY KEY,
    subject INTEGER NOT NULL REFERENCES conversations(number),
    turn TEXT NOT NULL,
    reason TEXT NOT NULL,
    at INTEGER NOT NULL,
    words TEXT,
    UNIQUE(subject, turn)
) STRICT;
CREATE INDEX team_results ON team_stop(subject, id);

-- An absent row means first look. Zero means a look that found no result.
CREATE TABLE team_look (
    caller INTEGER NOT NULL REFERENCES conversations(number),
    subject INTEGER NOT NULL REFERENCES conversations(number),
    through INTEGER NOT NULL,
    PRIMARY KEY(caller, subject)
) STRICT;

-- Both entrances replay the same committed answer. A pending reply is a
-- wait whose goal pause is still being confirmed.
CREATE TABLE team_request (
    id TEXT PRIMARY KEY,
    caller INTEGER NOT NULL REFERENCES conversations(number),
    turn TEXT, -- Only a successful declaration belongs to a turn.
    created INTEGER NOT NULL,
    command TEXT NOT NULL,
    answer TEXT
) STRICT;

-- At most one active wait and one winning notice. Act owns delivery evidence.
CREATE TABLE team_wait (
    caller INTEGER PRIMARY KEY REFERENCES conversations(number),
    request TEXT NOT NULL UNIQUE REFERENCES team_request(id),
    deadline INTEGER,
    notice TEXT,
    ready INTEGER,
    client TEXT UNIQUE REFERENCES attempt(client),
    withdrawn INTEGER NOT NULL DEFAULT 0 CHECK(withdrawn IN (0,1))
) STRICT;
CREATE TABLE team_target (
    caller INTEGER NOT NULL REFERENCES team_wait(caller) ON DELETE CASCADE,
    subject INTEGER NOT NULL REFERENCES conversations(number),
    PRIMARY KEY(caller, subject)
) STRICT;
CREATE INDEX team_waiters ON team_target(subject, caller);

-- Only the fact of a pause survives a gap in observation.
CREATE TABLE team_pause (
    caller INTEGER PRIMARY KEY REFERENCES conversations(number),
    goal TEXT
) STRICT;

CREATE TABLE team_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    paused INTEGER NOT NULL CHECK(paused IN (0,1))
) STRICT;
INSERT INTO team_control VALUES(1,0);
