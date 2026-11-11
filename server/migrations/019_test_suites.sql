-- FD-42: test cases and suites (spec §6.6 "Test cases", §6.11 "Prove it"). A case is a saved Playground session: its
-- channel, its player (a mirror patient id, or NULL for a new number), its patient messages and what the replay must
-- do. Admins group cases into suites and run them; a run replays each case through FD-30's dry run, so these five
-- tables are all a run ever writes. Times are written by the code from the clock. Inputs, replies and titles never
-- reach the logs.
CREATE TABLE test_cases (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  channel    TEXT NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email', 'webchat', 'voice')),
  patient_id TEXT, -- NULL: a new number
  -- JSON string[]: the session's patient messages, in order
  inputs     TEXT NOT NULL,
  -- JSON CaseExpectations
  expect     TEXT NOT NULL,
  created_by INTEGER REFERENCES agents (id), -- NULL: the owner
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE test_suites (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  lang       TEXT CHECK (lang IS NULL OR lang IN ('en', 'es', 'fa')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE test_suite_cases (
  suite_id INTEGER NOT NULL REFERENCES test_suites (id) ON DELETE CASCADE,
  case_id  INTEGER NOT NULL REFERENCES test_cases (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (suite_id, case_id)
);
CREATE INDEX test_suite_cases_case ON test_suite_cases (case_id);

CREATE TABLE test_runs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  suite_id          INTEGER NOT NULL REFERENCES test_suites (id) ON DELETE CASCADE,
  state             TEXT NOT NULL CHECK (state IN ('running', 'passed', 'failed', 'stopped', 'interrupted')),
  stop_reason       TEXT CHECK (stop_reason IS NULL OR stop_reason IN ('budget', 'timeout', 'staff', 'shutdown')),
  model             TEXT NOT NULL, -- <provider>:<model>
  setup_fingerprint TEXT NOT NULL,
  cases_total       INTEGER NOT NULL,
  cases_passed      INTEGER NOT NULL DEFAULT 0,
  cases_failed      INTEGER NOT NULL DEFAULT 0,
  cases_error       INTEGER NOT NULL DEFAULT 0,
  tokens            INTEGER NOT NULL DEFAULT 0,
  started_at        TEXT NOT NULL,
  finished_at       TEXT
);
CREATE INDEX test_runs_suite ON test_runs (suite_id, id);
-- The starts of the last hour, counted across suites.
CREATE INDEX test_runs_started ON test_runs (started_at);

CREATE TABLE test_results (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     INTEGER NOT NULL REFERENCES test_runs (id) ON DELETE CASCADE,
  case_id    INTEGER NOT NULL, -- no foreign key: a run's history outlives a deleted case
  case_title TEXT NOT NULL,
  position   INTEGER NOT NULL,
  outcome    TEXT NOT NULL CHECK (outcome IN ('passed', 'failed', 'error', 'skipped')),
  -- JSON CheckFailure[]: keys and counts only
  failures   TEXT NOT NULL DEFAULT '[]',
  error_code TEXT CHECK (error_code IS NULL OR error_code IN ('timeout', 'engine_failed', 'unknown_patient', 'no_address', 'budget', 'stopped')),
  -- JSON TestTurn[]; NULL once pruned (a suite's runs past its newest 5)
  turns      TEXT,
  UNIQUE (run_id, case_id)
);
