-- FD-84: the satisfaction survey after resolution (spec §6.11). One row is one question to one patient after one
-- resolution: queued by survey/job.ts from the status events, sent through the send gate, answered by the patient's 1 to 5
-- (survey/responder.ts). Its settings and its cursor are rows of `settings` (survey_settings, survey_cursor), not columns.
-- A demo-history row (demo = 1) is written by FD-78's generator and carries no message.
CREATE TABLE survey_requests (
  id              INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  -- the status event that resolved the thread; FD-79's episodeEnding finds the episode by it
  resolved_at     TEXT NOT NULL,
  handled_by      TEXT NOT NULL,
  channel         TEXT NOT NULL,
  -- gate/gate.ts' addressKey: a hash, so this table never holds an address
  address_key     TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('due', 'sending', 'sent', 'answered', 'expired', 'skipped')),
  reason          TEXT,
  send_at         TEXT NOT NULL,
  sent_at         TEXT,
  message_id      INTEGER,
  score           INTEGER CHECK (score BETWEEN 1 AND 5),
  answered_at     TEXT,
  demo            INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1)),
  created_at      TEXT NOT NULL,
  UNIQUE (conversation_id, resolved_at)
);
-- The send step reads the due rows by time.
CREATE INDEX survey_requests_state_send ON survey_requests (state, send_at);
-- "Surveyed in the last 30 days" is read by address.
CREATE INDEX survey_requests_address ON survey_requests (address_key, created_at);
-- The reports read answers by the resolution's time.
CREATE INDEX survey_requests_resolved ON survey_requests (resolved_at);
