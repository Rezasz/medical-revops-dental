-- Daily reports (FD-51, spec §6.5 pattern 4): one prepared snapshot per report workflow and practice day. `body` holds ids,
-- times and counts, never a name: names are filled from the mirror when it is read. Written by code from the practice clock.
CREATE TABLE report_runs (
  id          INTEGER PRIMARY KEY,
  workflow_key TEXT NOT NULL,
  day         TEXT NOT NULL,
  prepared_at TEXT NOT NULL,
  ms          INTEGER NOT NULL,
  -- JSON: ids, times and counts, never a name
  body        TEXT NOT NULL,
  -- JSON [{ id, label, ok }]
  sources     TEXT NOT NULL,
  pushes      INTEGER NOT NULL DEFAULT 0,
  demo_night  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (workflow_key, day)
);
CREATE INDEX report_runs_key_day ON report_runs (workflow_key, day DESC);
