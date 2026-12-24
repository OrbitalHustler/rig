-- Per-chat journal permissions never authorize automatic summaries.
UPDATE journal_auto SET enabled=0 WHERE enabled;
CREATE TABLE reader (
    enabled INTEGER NOT NULL DEFAULT 0,
    generation INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO reader DEFAULT VALUES;
CREATE TABLE summary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rig TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
    thread TEXT NOT NULL,
    turn TEXT NOT NULL,
    phase TEXT NOT NULL,
    generation INTEGER NOT NULL,
    due INTEGER NOT NULL,
    claimed INTEGER,
    input INTEGER,
    cached INTEGER,
    output INTEGER,
    lines TEXT,
    UNIQUE(rig,thread,turn,phase)
) STRICT;
CREATE INDEX summary_due ON summary(due) WHERE claimed IS NULL;
