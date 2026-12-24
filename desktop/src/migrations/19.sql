-- A terminal has no sender conversation. Keep its acceptance reason for
-- idempotent replies and distinguish it from the person's deferred words.
ALTER TABLE team_mail ADD COLUMN terminal_reason TEXT;
ALTER TABLE team_mail ADD COLUMN personal INTEGER
    GENERATED ALWAYS AS (sender IS NULL AND terminal_reason IS NULL) VIRTUAL;

DROP VIEW team_delivery;
CREATE VIEW team_delivery AS
    SELECT caller,client FROM team_wait WHERE client IS NOT NULL
    UNION SELECT pilot,client FROM team_stop WHERE client IS NOT NULL AND NOT seen
    UNION SELECT recipient,client FROM mail_status
        WHERE client IS NOT NULL AND NOT personal AND NOT seen AND delivery!='removed';
