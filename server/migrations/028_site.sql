-- The practice website (FD-67, spec §6.9): its pages, their published versions, the cookieless daily counts and the
-- visit attributions. `draft` and `published` are PageContent JSON (contracts/site.ts). No row holds an IP address or a
-- user agent: a visitor is a 16-byte HMAC under a salt replaced every practice day, and marks older than yesterday are
-- deleted by each day's first beacon. Times are written from the clock.
CREATE TABLE site_pages (
  id                INTEGER PRIMARY KEY,
  key               TEXT NOT NULL UNIQUE,
  path              TEXT NOT NULL UNIQUE,
  nav_label         TEXT NOT NULL,
  position          INTEGER NOT NULL,
  in_nav            INTEGER NOT NULL DEFAULT 1 CHECK (in_nav IN (0, 1)),
  draft             TEXT NOT NULL,
  draft_version     INTEGER NOT NULL DEFAULT 1,
  published         TEXT,
  published_version INTEGER,
  published_at      TEXT,
  published_by      INTEGER REFERENCES agents (id),
  archived          INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  -- the published version's website document (site/knowledge.ts); by id, so a changed path keeps one document
  knowledge_doc_id  INTEGER REFERENCES knowledge_docs (id) ON DELETE SET NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE site_page_versions (
  id           INTEGER PRIMARY KEY,
  page_id      INTEGER NOT NULL REFERENCES site_pages (id),
  version      INTEGER NOT NULL,
  content      TEXT NOT NULL,
  published_at TEXT NOT NULL,
  published_by INTEGER REFERENCES agents (id),
  UNIQUE (page_id, version)
);

-- page_id 0 is the whole site.
CREATE TABLE site_daily (
  day      TEXT NOT NULL,
  page_id  INTEGER NOT NULL,
  views    INTEGER NOT NULL DEFAULT 0,
  visitors INTEGER NOT NULL DEFAULT 0,
  chats    INTEGER NOT NULL DEFAULT 0,
  bookings INTEGER NOT NULL DEFAULT 0,
  forms    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, page_id)
);

CREATE TABLE site_visitor_marks (
  day     TEXT NOT NULL,
  mark    BLOB NOT NULL,
  page_id INTEGER NOT NULL,
  PRIMARY KEY (day, mark, page_id)
);

-- One row per webchat conversation the public chat opened, for the daily caps (30 per IP, 500 for the practice):
-- `ip_mark` is 16 bytes of HMAC over the IP under the day's salt, never the IP. Pruned with the visitor marks.
CREATE TABLE site_chat_starts (
  conversation_id INTEGER PRIMARY KEY REFERENCES conversations (id),
  day             TEXT NOT NULL,
  ip_mark         BLOB NOT NULL
);
CREATE INDEX site_chat_starts_day_mark ON site_chat_starts (day, ip_mark);

-- UTM values and our click id only: never a name, a number or an address.
CREATE TABLE attributions (
  id              INTEGER PRIMARY KEY,
  source          TEXT NOT NULL CHECK (source IN ('chat', 'booking', 'form', 'ad_lead')),
  conversation_id INTEGER REFERENCES conversations (id),
  ref             TEXT,
  page_id         INTEGER,
  utm_source      TEXT,
  utm_medium      TEXT,
  utm_campaign    TEXT,
  click_id        TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX attributions_campaign ON attributions (utm_campaign, created_at);
