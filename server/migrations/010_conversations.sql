-- FD-14: the one inbox's data core (spec §6.3, §6.4 "One queue"): patient and operations conversations, their
-- messages, an append-only event log, teams with members, and labels. Every time column is written by the code from
-- the clock (practice time, demo offset included), so there are no 'now' defaults. The leads core stays as it is.
CREATE TABLE teams (
  id         INTEGER PRIMARY KEY,
  key        TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE team_members (
  team_id  INTEGER NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  staff_id INTEGER NOT NULL REFERENCES agents (id),
  is_lead  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, staff_id)
);

CREATE TABLE labels (
  id         INTEGER PRIMARY KEY,
  key        TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE conversations (
  id                     INTEGER PRIMARY KEY,
  kind                   TEXT NOT NULL CHECK (kind IN ('patient', 'operations')),
  channel                TEXT CHECK (channel IN ('whatsapp', 'sms', 'email', 'webchat', 'voice', 'social', 'form')),
  address                TEXT,
  patient_id             TEXT,
  -- FD-29 owns identity
  identity               TEXT NOT NULL DEFAULT 'unknown' CHECK (identity IN ('unknown', 'unverified', 'verified')),
  ops_type               TEXT,
  ops_ref                TEXT,
  title                  TEXT,
  payload                TEXT NOT NULL DEFAULT '{}',
  status                 TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'snoozed', 'resolved')),
  snoozed_until          TEXT,
  priority               TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent', 'high', 'normal', 'low')),
  team_id                INTEGER REFERENCES teams (id),
  assignee_id            INTEGER REFERENCES agents (id),
  assistant              TEXT NOT NULL DEFAULT 'on' CHECK (assistant IN ('on', 'paused', 'off')),
  assistant_paused_until TEXT,
  -- the promise columns are FD-23's to fill
  promise_kind           TEXT CHECK (promise_kind IN ('first_reply', 'next_reply', 'resolution', 'approval', 'callback', 'due')),
  promise_due_at         TEXT,
  promise_breached_at    TEXT,
  last_inbound_at        TEXT,
  last_outbound_at       TEXT,
  last_activity_at       TEXT NOT NULL,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  CHECK (
    (kind = 'patient' AND channel IS NOT NULL AND address IS NOT NULL AND ops_type IS NULL)
    OR (kind = 'operations' AND channel IS NULL AND address IS NULL AND ops_type IS NOT NULL)
  )
);
-- One thread per channel and patient address; one open item per source reference.
CREATE UNIQUE INDEX conversations_patient_thread ON conversations (channel, address) WHERE kind = 'patient';
CREATE UNIQUE INDEX conversations_open_ops_ref ON conversations (ops_ref)
WHERE kind = 'operations' AND status != 'resolved' AND ops_ref IS NOT NULL;
CREATE INDEX conversations_queue ON conversations (status, priority, last_activity_at);
CREATE INDEX conversations_patient ON conversations (patient_id);

CREATE TABLE conversation_labels (
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  label_id        INTEGER NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, label_id)
);

CREATE TABLE conversation_messages (
  id                  INTEGER PRIMARY KEY,
  conversation_id     INTEGER NOT NULL REFERENCES conversations (id),
  kind                TEXT NOT NULL CHECK (kind IN ('message', 'note', 'draft', 'call_turn')),
  direction           TEXT NOT NULL CHECK (direction IN ('in', 'out', 'internal')),
  author_kind         TEXT NOT NULL CHECK (author_kind IN
                        ('patient', 'staff', 'break_glass', 'assistant', 'workflow', 'system', 'business_phone')),
  author_id           INTEGER REFERENCES agents (id),
  body                TEXT NOT NULL,
  subject             TEXT,
  media               TEXT NOT NULL DEFAULT '[]',
  provider_message_id TEXT,
  delivery            TEXT CHECK (delivery IN ('pending', 'sent', 'delivered', 'read', 'failed', 'blocked')),
  draft_state         TEXT CHECK (draft_state IN ('pending', 'sent', 'discarded')),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  -- a note or draft is internal; a message or call turn is not
  CHECK ((kind IN ('note', 'draft')) = (direction = 'internal')),
  -- only the patient writes an inbound message or call turn, and never a note, draft or outbound one
  CHECK ((direction = 'in') = (author_kind = 'patient')),
  -- a message typed on the business phone is an outbound message
  CHECK (author_kind != 'business_phone' OR (direction = 'out' AND kind = 'message')),
  -- a draft has a state, nothing else does
  CHECK ((kind = 'draft') = (draft_state IS NOT NULL)),
  -- an outbound message or call turn has a delivery state, nothing else does
  CHECK ((direction = 'out') = (delivery IS NOT NULL)),
  -- author_id is set exactly when the author is staff
  CHECK ((author_kind = 'staff') = (author_id IS NOT NULL))
);
CREATE UNIQUE INDEX conversation_messages_provider ON conversation_messages (conversation_id, provider_message_id)
WHERE provider_message_id IS NOT NULL;
-- Delivery callbacks find an outbound message by the provider's id alone (findOutboundByProviderId).
CREATE INDEX conversation_messages_provider_lookup ON conversation_messages (provider_message_id)
WHERE provider_message_id IS NOT NULL;
CREATE INDEX conversation_messages_thread ON conversation_messages (conversation_id, id);

CREATE TABLE conversation_events (
  id              INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  at              TEXT NOT NULL,
  actor_kind      TEXT NOT NULL CHECK (actor_kind IN
                    ('staff', 'break_glass', 'assistant', 'workflow', 'system', 'patient', 'business_phone')),
  actor_id        INTEGER,
  type            TEXT NOT NULL,
  detail          TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX conversation_events_thread ON conversation_events (conversation_id, id);

CREATE TRIGGER conversation_events_no_update BEFORE UPDATE ON conversation_events
BEGIN SELECT RAISE(ABORT, 'conversation_events is append-only'); END;
CREATE TRIGGER conversation_events_no_delete BEFORE DELETE ON conversation_events
BEGIN SELECT RAISE(ABORT, 'conversation_events is append-only'); END;
