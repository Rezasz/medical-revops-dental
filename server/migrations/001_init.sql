-- Lead Desk schema. All times are UTC ISO-8601 strings (Date.prototype.toISOString format).

CREATE TABLE agents (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name        TEXT NOT NULL,
  last_name         TEXT NOT NULL,
  email             TEXT,
  whatsapp          TEXT NOT NULL UNIQUE,
  pin_hash          TEXT,
  pin_failed_count  INTEGER NOT NULL DEFAULT 0,
  pin_locked_until  TEXT,
  -- JSON array of lockout times within the last 24 h; 3 entries void the PIN (pin_hash set to NULL)
  pin_lockouts_24h  TEXT NOT NULL DEFAULT '[]',
  categories        TEXT NOT NULL DEFAULT '[]',
  bitrix_user_id    TEXT,
  bayut_agent_ref   TEXT,
  pf_agent_ref      TEXT,
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  last_assigned_at  TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE playbooks (
  category                  TEXT PRIMARY KEY CHECK (category IN ('offplan', 'secondary', 'rental')),
  system_prompt             TEXT NOT NULL,
  fields                    TEXT NOT NULL DEFAULT '[]',
  opening_message           TEXT NOT NULL,
  handover_message_to_lead  TEXT NOT NULL,
  agent_message_template    TEXT NOT NULL,
  updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE leads (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  source             TEXT NOT NULL CHECK (source IN ('bayut', 'propertyfinder', 'whatsapp')),
  external_id        TEXT NOT NULL,
  name               TEXT,
  phone              TEXT NOT NULL,
  email              TEXT,
  category           TEXT CHECK (category IN ('offplan', 'secondary', 'rental')),
  status             TEXT NOT NULL DEFAULT 'new' CHECK (status IN (
                       'new', 'chatting', 'qualified', 'needs_agent', 'handed_over',
                       'contacted', 'viewing', 'won', 'lost', 'personal')),
  attention_reason   TEXT,
  collected          TEXT NOT NULL DEFAULT '{}',
  summary            TEXT,
  listing_ref        TEXT,
  portal_agent_ref   TEXT,
  agent_id           INTEGER REFERENCES agents(id),
  bitrix_lead_id     TEXT,
  bitrix_sync_error  TEXT,
  opening_sent_at    TEXT,
  ai_paused_until    TEXT,
  raw_payload        TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source, external_id)
);
CREATE INDEX leads_phone ON leads (phone);
CREATE INDEX leads_agent ON leads (agent_id);
CREATE INDEX leads_created ON leads (created_at);

CREATE TABLE messages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id        INTEGER NOT NULL REFERENCES leads(id),
  direction      TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  author         TEXT NOT NULL CHECK (author IN ('lead', 'ai', 'admin', 'agent', 'system')),
  agent_id       INTEGER REFERENCES agents(id),
  text           TEXT NOT NULL,
  wa_message_id  TEXT UNIQUE,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX messages_lead ON messages (lead_id, created_at);

CREATE TABLE wa_sessions (
  owner          TEXT PRIMARY KEY CHECK (owner = 'business' OR owner LIKE 'agent:%'),
  status         TEXT NOT NULL DEFAULT 'unlinked' CHECK (status IN ('unlinked', 'waiting_qr', 'linked', 'logged_out')),
  linked_number  TEXT,
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE lead_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id      INTEGER NOT NULL REFERENCES leads(id),
  type         TEXT NOT NULL CHECK (type IN ('created', 'status', 'assigned', 'ai_paused', 'ai_resumed')),
  from_status  TEXT,
  to_status    TEXT,
  agent_id     INTEGER REFERENCES agents(id),
  actor        TEXT NOT NULL CHECK (actor IN ('system', 'ai', 'admin', 'agent')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX lead_events_created ON lead_events (created_at);
CREATE INDEX lead_events_agent ON lead_events (agent_id, created_at);
CREATE INDEX lead_events_lead ON lead_events (lead_id, created_at);

CREATE TRIGGER lead_events_no_update BEFORE UPDATE ON lead_events
BEGIN SELECT RAISE(ABORT, 'lead_events is append-only'); END;
CREATE TRIGGER lead_events_no_delete BEFORE DELETE ON lead_events
BEGIN SELECT RAISE(ABORT, 'lead_events is append-only'); END;

CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  role        TEXT NOT NULL CHECK (role IN ('admin', 'agent')),
  agent_id    INTEGER REFERENCES agents(id),
  expires_at  TEXT NOT NULL,
  CHECK ((role = 'admin' AND agent_id IS NULL) OR (role = 'agent' AND agent_id IS NOT NULL))
);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- Portal payloads we cannot parse yet (no captured fixture for that source). Not in spec §3; see HANDOFF.
CREATE TABLE portal_inbox (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source       TEXT NOT NULL CHECK (source IN ('bayut', 'propertyfinder')),
  raw_payload  TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
