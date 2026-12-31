CREATE TABLE page_receipt(
    request TEXT PRIMARY KEY,
    fingerprint BLOB NOT NULL,
    reply TEXT NOT NULL
) STRICT;
CREATE TABLE conversation_note(
    owner TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    body TEXT NOT NULL
) STRICT;
