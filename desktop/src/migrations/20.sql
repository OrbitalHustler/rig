-- The current words can change before claim. A replay still names the original.
ALTER TABLE team_mail ADD COLUMN original TEXT;
ALTER TABLE draft ADD COLUMN revision TEXT;
ALTER TABLE see ADD COLUMN activity INTEGER;
