-- Online booking, lead forms and live-chat triggers (FD-69, spec §6.9 "Booking & forms"). A hold is our own 10-minute
-- row, never a Dentrix write (D15): it keeps the person's fields only until 24 hours after it closes, and the IP only
-- as a 16-byte HMAC under the day's salt (site/store.ts). A web request is the person's own ask to be texted, which
-- lets exactly one send within 10 minutes count as a reply at the gate (D6); only booking/webRequests.ts inserts one.
-- Times are written from the clock (practice time).
CREATE TABLE booking_holds (
  id                     INTEGER PRIMARY KEY,
  public_id              TEXT NOT NULL UNIQUE,
  state                  TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'booked', 'expired', 'declined', 'taken', 'needs_team', 'failed')),
  source                 TEXT NOT NULL CHECK (source IN ('site', 'embed', 'chat')),
  type                   TEXT NOT NULL,
  date                   TEXT NOT NULL,
  start                  TEXT NOT NULL,
  end                    TEXT NOT NULL,
  provider_id            TEXT NOT NULL,
  lang                   TEXT NOT NULL DEFAULT 'en',
  phone                  TEXT,
  first_name             TEXT,
  last_name              TEXT,
  date_of_birth          TEXT,
  email                  TEXT,
  ip_mark                BLOB,
  page_id                INTEGER,
  conversation_id        INTEGER REFERENCES conversations (id),
  origin_conversation_id INTEGER REFERENCES conversations (id),
  message_id             INTEGER,
  appointment_id         TEXT,
  created_at             TEXT NOT NULL,
  expires_at             TEXT NOT NULL,
  closed_at              TEXT
);
CREATE INDEX booking_holds_state_date_provider ON booking_holds (state, date, provider_id);
CREATE INDEX booking_holds_phone_created ON booking_holds (phone, created_at);

CREATE TABLE web_requests (
  id              INTEGER PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('booking', 'form', 'ad_lead')),
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  state           TEXT NOT NULL CHECK (state IN ('open', 'answered')),
  created_at      TEXT NOT NULL,
  answered_at     TEXT
);

CREATE TABLE site_forms (
  id         INTEGER PRIMARY KEY,
  key        TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  fields     TEXT NOT NULL,
  team_key   TEXT NOT NULL,
  reply      TEXT NOT NULL CHECK (reply IN ('assistant', 'team')),
  first_text TEXT NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1,
  position   INTEGER NOT NULL,
  updated_by INTEGER REFERENCES agents (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE form_submissions (
  id              INTEGER PRIMARY KEY,
  form_id         INTEGER NOT NULL REFERENCES site_forms (id),
  conversation_id INTEGER REFERENCES conversations (id),
  web_request_id  INTEGER,
  display_name    TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'texted', 'blocked', 'with_team', 'failed')),
  page_id         INTEGER,
  ip_mark         BLOB,
  created_at      TEXT NOT NULL
);

CREATE TABLE chat_triggers (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  page_id       INTEGER REFERENCES site_pages (id),
  message       TEXT NOT NULL,
  delay_seconds INTEGER NOT NULL CHECK (delay_seconds BETWEEN 0 AND 120),
  hours         TEXT NOT NULL CHECK (hours IN ('any', 'office')),
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_by    INTEGER REFERENCES agents (id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- The sites allowed to frame the booking page, the forms and the chat widget (D8): exact https origins, at most 10.
INSERT INTO settings (key, value) VALUES ('site_embed_origins', '[]') ON CONFLICT (key) DO NOTHING;
