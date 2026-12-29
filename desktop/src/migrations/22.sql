CREATE TABLE conversation_model (
    rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
    model TEXT NOT NULL,
    effort TEXT NOT NULL
) STRICT;
