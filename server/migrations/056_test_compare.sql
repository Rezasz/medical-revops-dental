-- FD-105: a comparison of two models over a suite. Run a starts at once; run b starts when a has ended, so run_b is null
-- until then, and stays null when a was stopped or interrupted. Both runs are ordinary test_runs rows.
CREATE TABLE test_comparisons (
  id         INTEGER PRIMARY KEY,
  suite_id   INTEGER NOT NULL REFERENCES test_suites (id) ON DELETE CASCADE,
  run_a      INTEGER NOT NULL REFERENCES test_runs (id) ON DELETE CASCADE,
  run_b      INTEGER REFERENCES test_runs (id) ON DELETE CASCADE,
  model_b    TEXT NOT NULL, -- <provider>:<model>, so a second run that never started is named
  created_by INTEGER REFERENCES agents (id),
  created_at TEXT NOT NULL
);
