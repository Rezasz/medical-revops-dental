-- Exception checks (FD-54, spec §6.5 pattern 3): one row per thing a check looked at (a visit's eligibility), and one
-- row per scheduled job of a check. Times are written by code from the practice clock; `lease_until` is real ms.

CREATE TABLE exception_checks (
  id              INTEGER PRIMARY KEY,
  check_key       TEXT NOT NULL,
  ref             TEXT NOT NULL,
  patient_id      TEXT,
  appointment_id  TEXT,
  -- the open or last item
  conversation_id INTEGER REFERENCES conversations(id),
  state           TEXT NOT NULL,
  reason          TEXT,
  -- the visit's start or the check's deadline
  due_at          TEXT,
  checked_at      TEXT,
  next_check_at   TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  -- real ms: a person's action holds the row until then
  lease_until     INTEGER,
  -- ids and codes only, never a name, a carrier or a date of birth
  data            TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (check_key, ref)
);
CREATE INDEX exception_checks_due ON exception_checks (check_key, state, next_check_at);
CREATE INDEX exception_checks_conversation ON exception_checks (conversation_id);
CREATE INDEX exception_checks_patient ON exception_checks (patient_id);

CREATE TABLE exception_runs (
  check_key        TEXT NOT NULL,
  job              TEXT NOT NULL,
  run_day          TEXT,
  run_started_at   TEXT,
  run_done         INTEGER NOT NULL DEFAULT 1,
  last_run_at      TEXT,
  last_ok_at       TEXT,
  last_error_class TEXT,
  -- JSON counts
  last_counts      TEXT,
  cursor           INTEGER,
  PRIMARY KEY (check_key, job)
);
