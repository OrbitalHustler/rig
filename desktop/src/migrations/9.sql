-- Replay compares the original creation request even after agent publications.
ALTER TABLE links ADD COLUMN initial INTEGER NOT NULL DEFAULT 1 CHECK(initial IN (0,1));

ALTER TABLE pages ADD COLUMN author TEXT NOT NULL DEFAULT 'Unknown';
ALTER TABLE pages ADD COLUMN author_rig TEXT REFERENCES conversations(rig);
ALTER TABLE pages ADD COLUMN edited INTEGER;
ALTER TABLE pages ADD COLUMN operation TEXT NOT NULL DEFAULT 'baseline';
ALTER TABLE pages ADD COLUMN reason TEXT NOT NULL DEFAULT 'Before history';
ALTER TABLE pages ADD COLUMN source_revision INTEGER;

CREATE TABLE page_versions (
    page INTEGER NOT NULL REFERENCES pages(id),
    revision INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    author TEXT NOT NULL,
    author_rig TEXT REFERENCES conversations(rig),
    edited INTEGER,
    operation TEXT NOT NULL,
    reason TEXT NOT NULL,
    source_revision INTEGER,
    PRIMARY KEY(page, revision)
) STRICT;

CREATE VIEW page_history AS
    SELECT id AS page,revision,title,body,author,author_rig,edited,operation,reason,source_revision FROM pages
    UNION ALL SELECT * FROM page_versions;

CREATE TRIGGER keep_page BEFORE UPDATE OF title,body ON pages
WHEN (old.title != new.title OR old.body != new.body)
 AND NOT (old.operation='edit' AND new.operation='edit'
          AND new.edited-old.edited BETWEEN 0 AND 899999)
BEGIN
    INSERT INTO page_versions VALUES(old.id,old.revision,old.title,old.body,
        old.author,old.author_rig,old.edited,old.operation,old.reason,old.source_revision);
END;
