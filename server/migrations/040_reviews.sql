-- FD-70: the review platforms' mirror, drafted replies, the post claim and staff-picked links. Times are written by the
-- code, from the clock.

CREATE TABLE review_platforms (
  key          TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  connected    INTEGER NOT NULL,
  rating       REAL,
  review_count INTEGER NOT NULL DEFAULT 0,
  public_url   TEXT,
  review_url   TEXT,
  synced_at    TEXT NOT NULL
);

CREATE TABLE reviews (
  id             INTEGER PRIMARY KEY,
  platform       TEXT NOT NULL,
  external_id    TEXT NOT NULL,
  author         TEXT NOT NULL,
  rating         INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body           TEXT NOT NULL,
  posted_at      TEXT NOT NULL,
  reply_body     TEXT,
  replied_at     TEXT,
  reply_by       TEXT CHECK (reply_by IN ('app', 'platform')),
  reply_staff_id INTEGER REFERENCES agents(id),
  draft_body     TEXT,
  draft_source   TEXT CHECK (draft_source IN ('model', 'template')),
  draft_at       TEXT,
  regen_day      TEXT,
  regen_count    INTEGER NOT NULL DEFAULT 0,
  dismissed_at   TEXT,
  topics         TEXT NOT NULL DEFAULT '[]',
  synced_at      TEXT NOT NULL,
  UNIQUE (platform, external_id)
);
CREATE INDEX reviews_posted_at ON reviews (posted_at);

-- The post claim: one row per review, taken by a conditional insert or update before the platform is called.
CREATE TABLE review_posts (
  review_id  INTEGER PRIMARY KEY REFERENCES reviews(id),
  client_ref TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('posting', 'posted', 'failed')),
  staff_id   INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

-- Only a staff member's pick in the private follow-up writes a row.
CREATE TABLE review_links (
  review_id  INTEGER PRIMARY KEY REFERENCES reviews(id),
  patient_id TEXT NOT NULL,
  linked_by  INTEGER NOT NULL REFERENCES agents(id),
  linked_at  TEXT NOT NULL
);

CREATE TABLE review_sync_state (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  next_seq    INTEGER NOT NULL DEFAULT 0,
  last_ok_at  TEXT,
  error_class TEXT
);
