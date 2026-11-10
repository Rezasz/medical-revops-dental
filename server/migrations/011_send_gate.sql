-- FD-16: the one send gate (spec §6.3). Every outbound patient message leaves a send_log row: ids, enum values and the
-- address hash only, never the address, the content or a name. Opt-outs are kept per channel and address (a row means
-- opted out), and the demo allowlist keeps fictional-data mode from messaging a real WhatsApp number.
CREATE TABLE send_log (
  id              INTEGER PRIMARY KEY,
  -- the caller's idempotency key: a repeat returns the first decision and sends nothing
  client_ref      TEXT UNIQUE,
  conversation_id INTEGER REFERENCES conversations (id),
  message_id      INTEGER,
  channel         TEXT NOT NULL,
  patient_id      TEXT,
  -- sha256 of channel:address, hex
  address_key     TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('reply', 'proactive')),
  author_kind     TEXT NOT NULL,
  workflow_key    TEXT,
  priority        TEXT,
  outcome         TEXT NOT NULL CHECK (outcome IN ('reserved', 'sent', 'failed', 'blocked')),
  -- a block reason, or a failed send's channel error code
  reason          TEXT,
  practice_day    TEXT NOT NULL,
  at              TEXT NOT NULL
);
CREATE INDEX send_log_patient_day ON send_log (patient_id, practice_day);
CREATE INDEX send_log_address_day ON send_log (address_key, practice_day);
CREATE INDEX send_log_workflow_day ON send_log (workflow_key, practice_day);

CREATE TABLE channel_opt_outs (
  channel      TEXT NOT NULL,
  address      TEXT NOT NULL,
  opted_out_at TEXT NOT NULL,
  -- 1 until Dentrix has the preference for every patient on the address
  pms_pending  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel, address)
);

CREATE TABLE demo_allowlist (
  phone    TEXT PRIMARY KEY, -- E.164
  label    TEXT NOT NULL,
  added_by INTEGER REFERENCES agents (id),
  added_at TEXT NOT NULL
);

INSERT INTO settings (key, value) VALUES ('outreach_paused', 'false') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('outreach_batch_caps', '{}') ON CONFLICT (key) DO NOTHING;
