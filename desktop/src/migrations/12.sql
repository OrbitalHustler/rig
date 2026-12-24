-- Leave the last pre-frame workspace intact for the first load and rollback.
CREATE TABLE frame (id INTEGER PRIMARY KEY CHECK(id=1), layout TEXT NOT NULL) STRICT;
