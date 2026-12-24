-- NULL at either end means the person. A claim and a read are separate
-- facts. The attempt owns all provider evidence for the entire delivery.
CREATE TABLE team_mail (
    id INTEGER PRIMARY KEY,
    request TEXT NOT NULL UNIQUE,
    sender INTEGER REFERENCES conversations(number),
    recipient INTEGER REFERENCES conversations(number),
    reply_to TEXT REFERENCES team_mail(request),
    created INTEGER NOT NULL,
    why TEXT,
    words TEXT NOT NULL,
    client TEXT REFERENCES attempt(client),
    seen INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX mail_replies ON team_mail(reply_to) WHERE reply_to IS NOT NULL;
ALTER TABLE draft ADD COLUMN reply_to TEXT REFERENCES team_mail(request);
CREATE INDEX mail_inbox ON team_mail(recipient,id);
CREATE INDEX mail_outbox ON team_mail(sender,id);
CREATE INDEX mail_client ON team_mail(client) WHERE client IS NOT NULL;

CREATE VIEW mail_waiting AS
    SELECT * FROM team_mail
    WHERE recipient IS NOT NULL AND client IS NULL AND NOT seen AND NOT closed;

-- Retrying keeps the group. Late evidence on any attempt can prove
-- delivery or keep the answer in flight even if a retry was removed.
CREATE VIEW mail_status AS
    WITH RECURSIVE retries(root,id) AS (
        SELECT client,id FROM attempt WHERE client IN (SELECT client FROM team_mail WHERE client IS NOT NULL)
        UNION ALL SELECT r.root,a.id FROM retries r JOIN attempt a ON a.retry_of=r.id
    ), attempts AS (
        SELECT r.root,a.id,a.client,a.confirmed,a.read_turn,CASE
            WHEN a.removal='deleted' THEN 'removed'
            WHEN a.conflict IS NOT NULL OR a.removal='requested' THEN 'unknown'
            WHEN a.evidence='pending' AND a.diagnostic IS NOT NULL THEN 'unknown'
            ELSE a.evidence END AS status
        FROM retries r JOIN attempt a ON a.id=r.id
    )
    SELECT m.*, a.client AS submission, a.confirmed,
        CASE WHEN a.status='read' THEN a.read_turn END AS read_turn, CASE
        WHEN m.closed AND m.sender IS NULL THEN 'removed'
        WHEN m.seen THEN 'read'
        WHEN m.client IS NULL THEN 'waiting'
        ELSE a.status END AS delivery
    FROM team_mail m LEFT JOIN attempts a ON a.id=(
        SELECT id FROM attempts WHERE root=m.client
        ORDER BY status='read' DESC,status='queued' DESC,status='pending' DESC,
                 status='unknown' DESC,id DESC LIMIT 1
    );

DROP VIEW team_delivery;
CREATE VIEW team_delivery AS
    SELECT caller,client FROM team_wait WHERE client IS NOT NULL
    UNION SELECT pilot,client FROM team_stop WHERE client IS NOT NULL AND NOT seen
    UNION SELECT recipient,client FROM mail_status
        WHERE client IS NOT NULL AND sender IS NOT NULL AND NOT seen AND delivery!='removed';
