-- Only the Window may append. Document versions come from accepted events.
CREATE TABLE document_events (
    node INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    recorded INTEGER NOT NULL,
    event TEXT NOT NULL,
    PRIMARY KEY(node, position)
) STRICT;
