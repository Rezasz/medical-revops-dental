-- FD-74: the practice's search visibility (spec §6.9 Campaigns › SEO·GEO·AEO·AIO), as the `visibility` connector reports it:
-- the four scores' weekly points, the tracked patient questions with their Google rank and AI citations, and when it was
-- last read. A sync replaces the points and the questions in one transaction; times are written by the code, from the
-- practice clock. A question is a public search phrase, never a patient's detail.

CREATE TABLE visibility_scores (
  metric TEXT NOT NULL,
  date   TEXT NOT NULL,
  value  REAL NOT NULL,
  PRIMARY KEY (metric, date)
);

CREATE TABLE visibility_queries (
  id          TEXT PRIMARY KEY,
  query       TEXT NOT NULL,
  google_rank INTEGER,
  ai_overview INTEGER NOT NULL,
  chatgpt     INTEGER NOT NULL,
  perplexity  INTEGER NOT NULL,
  checked_on  TEXT NOT NULL,
  synced_at   TEXT NOT NULL
);

-- One row, written when the schema is: as_of is null until a sync has read the provider.
CREATE TABLE visibility_sync (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  as_of       TEXT,
  last_ok_at  TEXT,
  last_try_at TEXT,
  error_class TEXT
);
INSERT INTO visibility_sync (id) VALUES (1);
