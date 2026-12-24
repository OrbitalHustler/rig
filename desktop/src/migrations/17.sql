-- Coverage belongs to Codex. A cut turn may still receive its final ending.
-- The empty turn denotes a verified imported launch folder.
CREATE TABLE folder_scan (
    rig TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
    thread TEXT NOT NULL,
    turn TEXT NOT NULL,
    final INTEGER NOT NULL,
    ready INTEGER NOT NULL,
    PRIMARY KEY (rig,thread,turn)
) STRICT;
-- Each Git lookup succeeds independently. NULL paths can be retried locally.
CREATE TABLE folder_use (
    rig TEXT NOT NULL,
    thread TEXT NOT NULL,
    turn TEXT NOT NULL,
    dir TEXT NOT NULL,
    path TEXT,
    PRIMARY KEY (rig,thread,turn,dir),
    FOREIGN KEY (rig,thread,turn) REFERENCES folder_scan ON DELETE CASCADE
) STRICT;
CREATE TABLE folder_state (
    path TEXT PRIMARY KEY,
    checked INTEGER NOT NULL,
    info TEXT
) STRICT;
