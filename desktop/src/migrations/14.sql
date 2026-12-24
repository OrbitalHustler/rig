-- No pilot means the result goes to the person using Rig.
ALTER TABLE conversations ADD COLUMN pilot INTEGER REFERENCES conversations(number);

-- Changing an existing assignment requires the window's answer to this request.
CREATE TABLE team_change (
    subject INTEGER PRIMARY KEY REFERENCES conversations(number),
    request TEXT NOT NULL UNIQUE REFERENCES team_request(id)
) STRICT;

-- A report belongs to the pilot at the time of the stop. Claim and read
-- are independent. A later receipt cannot hide an earlier uncertain result.
ALTER TABLE team_stop ADD COLUMN pilot INTEGER REFERENCES conversations(number);
ALTER TABLE team_stop ADD COLUMN client TEXT REFERENCES attempt(client);
ALTER TABLE team_stop ADD COLUMN seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0,1));
CREATE INDEX team_unread ON team_stop(pilot,id) WHERE pilot IS NOT NULL AND NOT seen;
CREATE INDEX team_claim ON team_stop(client) WHERE client IS NOT NULL;
CREATE VIEW team_delivery AS
    SELECT caller,client FROM team_wait WHERE client IS NOT NULL
    UNION SELECT pilot,client FROM team_stop WHERE client IS NOT NULL AND NOT seen;
