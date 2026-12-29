CREATE TABLE app_catalog (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    generation TEXT NOT NULL
) STRICT;
INSERT INTO app_catalog VALUES(1, lower(hex(randomblob(16))));

CREATE TABLE app_releases (
    id TEXT NOT NULL,
    version TEXT NOT NULL,
    name TEXT NOT NULL,
    format INTEGER NOT NULL,
    command TEXT,
    approved INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(id,version)
) STRICT;

-- Keep each node and app pair across detach. An instance never changes owners.
CREATE TABLE app_instances (
    id TEXT PRIMARY KEY,
    node INTEGER NOT NULL REFERENCES pages(id),
    app TEXT NOT NULL,
    version TEXT NOT NULL,
    attached INTEGER NOT NULL,
    opening TEXT NOT NULL,
    revision INTEGER NOT NULL,
    UNIQUE(node,app),
    FOREIGN KEY(app,version) REFERENCES app_releases(id,version)
) STRICT;
CREATE UNIQUE INDEX attached_app ON app_instances(node) WHERE attached=1;

-- Record both the original request for exact replay and the resolved target
-- for the desktop. First attachment publishes the instance only on success.
CREATE TABLE app_requests (
    request_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    node INTEGER NOT NULL REFERENCES pages(id),
    app TEXT NOT NULL,
    version TEXT NOT NULL,
    opening TEXT NOT NULL,
    revision INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    input TEXT NOT NULL,
    FOREIGN KEY(app,version) REFERENCES app_releases(id,version)
) STRICT;
CREATE UNIQUE INDEX pending_app ON app_requests(node) WHERE status='pending';
