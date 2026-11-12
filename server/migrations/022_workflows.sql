-- The workflow engine (FD-44, spec §6.5): a workflow is a pattern plus its settings, each edit a new version; a run is
-- one subject's way through a cadence, and each step it takes is one row written before its send (its client_ref).

CREATE TABLE workflows (
  id          INTEGER PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE CHECK (
                length(key) BETWEEN 2 AND 48 AND substr(key, 1, 1) BETWEEN 'a' AND 'z' AND key NOT GLOB '*[^a-z0-9_]*'
                AND key NOT IN ('audiences', 'runs')),
  pattern     TEXT NOT NULL CHECK (pattern IN ('cadence', 'exception', 'report')),
  kind        TEXT CHECK (kind IS NULL OR kind IN ('speed_to_lead', 'treatment', 'recall', 'no_show', 'balance', 'reactivation', 'review')),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  status      TEXT NOT NULL DEFAULT 'off' CHECK (status IN ('on', 'off', 'archived')),
  version     INTEGER NOT NULL CHECK (version >= 1),
  banner      TEXT,
  seeded      INTEGER NOT NULL DEFAULT 0 CHECK (seeded IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  CHECK ((pattern = 'cadence') = (kind IS NOT NULL))
);

CREATE TABLE workflow_versions (
  id              INTEGER PRIMARY KEY,
  workflow_id     INTEGER NOT NULL REFERENCES workflows (id),
  version         INTEGER NOT NULL CHECK (version >= 1),
  settings        TEXT NOT NULL,
  created_by_kind TEXT NOT NULL,
  created_by_id   INTEGER,
  created_at      TEXT NOT NULL,
  UNIQUE (workflow_id, version)
);

CREATE TRIGGER workflow_versions_no_update BEFORE UPDATE ON workflow_versions
BEGIN
  SELECT RAISE(ABORT, 'workflow_versions is append-only');
END;

CREATE TRIGGER workflow_versions_no_delete BEFORE DELETE ON workflow_versions
BEGIN
  SELECT RAISE(ABORT, 'workflow_versions is append-only');
END;

CREATE TABLE workflow_runs (
  id              INTEGER PRIMARY KEY,
  workflow_id     INTEGER NOT NULL REFERENCES workflows (id),
  subject_kind    TEXT NOT NULL CHECK (subject_kind IN ('patient', 'conversation')),
  subject_id      TEXT NOT NULL,
  patient_id      TEXT,
  conversation_id INTEGER,
  audience_ref    TEXT NOT NULL,
  anchor          TEXT NOT NULL,
  rank            REAL NOT NULL DEFAULT 0,
  state           TEXT NOT NULL CHECK (state IN ('active', 'paused', 'exited', 'completed')),
  next_step_id    TEXT,
  last_step_id    TEXT,
  -- minutes from the anchor of the last step passed (sent, skipped or opened), null before the first
  last_offset     INTEGER,
  next_due_at     TEXT,
  first_due_at    TEXT,
  claimed_by      TEXT,
  -- real ms: a lease never moves with demo time
  claim_until     INTEGER,
  exit_reason     TEXT CHECK (exit_reason IS NULL OR exit_reason IN (
                    'booked', 'paid', 'replied', 'treatment_scheduled', 'review_left',
                    'opted_out', 'handed_off', 'exhausted', 'stopped', 'not_eligible', 'no_address')),
  goal            TEXT CHECK (goal IS NULL OR goal IN ('booked', 'paid', 'replied', 'treatment_scheduled', 'review_left')),
  goal_ref        TEXT,
  goal_at         TEXT,
  last_sent_at    TEXT,
  replied_at      TEXT,
  checked_at      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  ended_at        TEXT,
  UNIQUE (workflow_id, subject_kind, subject_id, audience_ref)
);
CREATE INDEX workflow_runs_due ON workflow_runs (workflow_id, state, next_due_at);
CREATE INDEX workflow_runs_patient ON workflow_runs (patient_id, state);
CREATE INDEX workflow_runs_conversation ON workflow_runs (conversation_id);

CREATE TABLE workflow_run_steps (
  id              INTEGER PRIMARY KEY,
  run_id          INTEGER NOT NULL REFERENCES workflow_runs (id),
  step_id         TEXT NOT NULL,
  version         INTEGER NOT NULL,
  attempt         INTEGER NOT NULL CHECK (attempt >= 1),
  kind            TEXT NOT NULL,
  -- no CHECK: FD-66 records a call step's dial as voice
  channel         TEXT,
  client_ref      TEXT NOT NULL UNIQUE,
  outcome         TEXT NOT NULL CHECK (outcome IN ('claimed', 'sent', 'failed', 'blocked', 'skipped', 'deferred', 'task')),
  reason          TEXT,
  message_id      INTEGER,
  conversation_id INTEGER,
  item_id         INTEGER,
  at              TEXT NOT NULL,
  UNIQUE (run_id, step_id, attempt)
);
CREATE INDEX workflow_run_steps_conversation ON workflow_run_steps (conversation_id, outcome, at);

-- One row per daily job (FD-51, FD-54): the practice day it last ran.
CREATE TABLE workflow_daily (
  key TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  at  TEXT NOT NULL
);
