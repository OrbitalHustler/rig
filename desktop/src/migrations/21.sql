-- An edit's ID is also its launch request, even across a window restart.
CREATE TABLE node_draft (
    node INTEGER PRIMARY KEY REFERENCES pages(id),
    request TEXT UNIQUE NOT NULL,
    text TEXT NOT NULL
) STRICT;
