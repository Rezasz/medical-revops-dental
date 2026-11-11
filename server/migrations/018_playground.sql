-- FD-34: the Playground (spec §6.6). Staff play a patient; each turn is FD-30's dry run, so these three tables are all a
-- session ever writes. A session belongs to the person who made it (staff_id NULL: the owner). Times are written by the
-- code from the clock. Messages hold what staff typed and the would-be replies; turns hold the trace as the engine
-- returned it. Logs never carry either.
CREATE TABLE playground_sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id     INTEGER REFERENCES agents (id), -- NULL: the owner
  channel      TEXT NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email', 'webchat', 'voice')),
  address      TEXT NOT NULL,
  patient_id   TEXT,
  assistant    TEXT NOT NULL DEFAULT 'on' CHECK (assistant IN ('on', 'paused')),
  scenario_key TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX playground_sessions_staff ON playground_sessions (staff_id, id);

CREATE TABLE playground_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES playground_sessions (id) ON DELETE CASCADE,
  direction  TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  body       TEXT NOT NULL,
  turn_id    INTEGER,
  at         TEXT NOT NULL
);
CREATE INDEX playground_messages_session ON playground_messages (session_id, id);

CREATE TABLE playground_turns (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   INTEGER NOT NULL REFERENCES playground_sessions (id) ON DELETE CASCADE,
  outcome      TEXT NOT NULL,
  scenario_key TEXT,
  -- JSON TurnStep[], as runDry returned them (actions' arguments already masked by FD-29)
  steps        TEXT NOT NULL,
  tokens_in    INTEGER,
  tokens_out   INTEGER,
  latency_ms   INTEGER NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX playground_turns_session ON playground_turns (session_id, id);
