CREATE TABLE pages (
    id INTEGER PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    parent_id INTEGER REFERENCES pages(id) CHECK (parent_id IS NULL OR parent_id != id),
    position INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER
) STRICT;

CREATE INDEX siblings ON pages(parent_id,position);

CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), layout TEXT NOT NULL) STRICT;

CREATE TABLE conversations (
    number INTEGER PRIMARY KEY,
    rig TEXT UNIQUE NOT NULL,
    page INTEGER NOT NULL REFERENCES pages(id),
    cwd TEXT NOT NULL,
    account TEXT NOT NULL,
    root TEXT NOT NULL,
    session TEXT,
    nonce TEXT UNIQUE,
    pin TEXT,
    provider TEXT NOT NULL DEFAULT 'claude' CHECK(provider IN ('claude','codex')),
    CHECK (pin IS NULL OR nonce IS NOT NULL),
    CHECK (nonce IS NULL OR session IS NOT NULL),
    UNIQUE(provider,root,session)
) STRICT;
