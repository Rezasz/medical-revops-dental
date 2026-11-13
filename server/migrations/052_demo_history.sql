-- FD-78: demo history (spec §11.1). The generator writes past activity into these five tables, and flags it so the
-- "Includes demo history" note can count it and the demo reset can tell it from live rows. A row it writes hangs
-- by a NOT NULL foreign key on a flagged row (messages, events, labels, assistant turns, run steps, offers) or is flagged
-- itself, so nothing else needs the column. Live code never sets it: the default is 0.

ALTER TABLE conversations ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE calls         ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE workflow_runs ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE waitlist_fills ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE callbacks     ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));

-- demoNotice counts flagged conversations by created_at and calls by started_at.
CREATE INDEX conversations_demo_created ON conversations (created_at) WHERE demo = 1;
CREATE INDEX calls_demo_started ON calls (started_at) WHERE demo = 1;
