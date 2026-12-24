-- A return is another stretch. The original reservation remains addressable
-- even after all of its links have ended. Old boundaries are unknown.
ALTER TABLE links RENAME TO original_links;
CREATE TABLE links (
    id INTEGER PRIMARY KEY,
    rig TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
    node INTEGER NOT NULL REFERENCES pages(id),
    initial INTEGER NOT NULL DEFAULT 1 CHECK(initial IN (0,1)),
    opened INTEGER DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
    first_turn TEXT,
    ended INTEGER,
    last_turn TEXT
) STRICT;
INSERT INTO links(rig,node,initial,opened) SELECT rig,node,initial,NULL FROM original_links;
DROP TABLE original_links;
CREATE UNIQUE INDEX working ON links(rig,node) WHERE ended IS NULL;
CREATE INDEX links_node ON links(node,rig);
CREATE VIEW current_links AS SELECT * FROM links WHERE ended IS NULL;

-- The request answer is immutable even when approval comes later.
CREATE TABLE adoption (
    request TEXT PRIMARY KEY REFERENCES team_request(id),
    at INTEGER NOT NULL
) STRICT;
