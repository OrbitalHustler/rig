CREATE TABLE links (
    rig TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
    node INTEGER NOT NULL REFERENCES pages(id),
    PRIMARY KEY (rig,node)
) STRICT;

INSERT INTO links SELECT rig,page FROM conversations;
CREATE INDEX links_node ON links(node,rig);
