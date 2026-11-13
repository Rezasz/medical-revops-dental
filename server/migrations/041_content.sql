-- FD-75: the content library (spec §6.9): posts, scripts, articles, ads and emails, each with its source, channels and
-- status, and the featured patient's photo-consent state. Times are written by the code, from the practice clock. No
-- picture is stored: `visual` describes it in words.

CREATE TABLE content_items (
  id                   INTEGER PRIMARY KEY,
  type                 TEXT NOT NULL CHECK (type IN ('social_post', 'video_script', 'blog_article', 'ad_creative', 'email_newsletter')),
  title                TEXT NOT NULL,
  body                 TEXT NOT NULL,
  visual               TEXT,
  channels             TEXT NOT NULL DEFAULT '[]',
  tags                 TEXT NOT NULL DEFAULT '[]',
  status               TEXT NOT NULL CHECK (status IN ('drafting', 'needs_consent', 'in_review', 'approved', 'scheduled', 'published')),
  source               TEXT NOT NULL,
  source_ref           TEXT,
  ai                   INTEGER NOT NULL DEFAULT 0,
  featured_patient_id  TEXT,
  consent_state        TEXT CHECK (consent_state IN ('on_file', 'needed', 'requested')),
  consent_requested_at TEXT,
  consent_checked_at   TEXT,
  scheduled_for        TEXT,
  published_at         TEXT,
  review_note          TEXT,
  version              INTEGER NOT NULL DEFAULT 1,
  created_by           INTEGER REFERENCES agents(id),
  updated_by           INTEGER REFERENCES agents(id),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX content_items_status ON content_items (status);
CREATE INDEX content_items_scheduled_for ON content_items (scheduled_for);
CREATE INDEX content_items_source ON content_items (source, source_ref);
