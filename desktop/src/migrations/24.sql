-- Authorship belongs to a revision, independently of any visit.
CREATE TABLE publication (
    page INTEGER NOT NULL REFERENCES pages(id),
    revision INTEGER NOT NULL,
    rig TEXT NOT NULL REFERENCES conversations(rig),
    turn TEXT,
    PRIMARY KEY(page,revision)
) STRICT;
CREATE INDEX by_author ON publication(rig,page);
ALTER TABLE links ADD COLUMN first_item TEXT;
ALTER TABLE links ADD COLUMN last_item TEXT;
ALTER TABLE links ADD COLUMN source TEXT NOT NULL DEFAULT 'launch';
ALTER TABLE links ADD COLUMN reason TEXT;
-- Old non-launch visits may be explicit choices. Preserve them.
UPDATE links SET source='manual' WHERE NOT initial OR ended IS NOT NULL;
CREATE TABLE node_status (
    node INTEGER PRIMARY KEY REFERENCES pages(id),
    line TEXT NOT NULL,
    rig TEXT NOT NULL REFERENCES conversations(rig),
    at INTEGER NOT NULL
) STRICT;

-- A single worker owns admission. New messages advance generation even
-- while it works. Only a successful transaction moves the cursor.
CREATE TABLE bookkeeping (
    rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
    generation INTEGER NOT NULL DEFAULT 1,
    due INTEGER,
    last_run INTEGER,
    cursor TEXT,
    compact INTEGER NOT NULL,
    window_size INTEGER
) STRICT;
CREATE TABLE book_log (
    id INTEGER PRIMARY KEY,
    rig TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    outcome TEXT NOT NULL,
    metrics TEXT NOT NULL,
    changes TEXT
) STRICT;
