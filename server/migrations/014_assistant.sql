-- FD-30: the assistant (spec §6.6). Scenarios the engine matches a turn to, one row per assistant turn with its trace,
-- and the write actions a draft proposes until staff approve or discard it. Times are written by the code from the
-- clock. A trace holds ids, keys, enum values and the steps' details as the engine wrote them; logs never do.
CREATE TABLE scenarios (
  id           INTEGER PRIMARY KEY,
  key          TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  when_applies TEXT NOT NULL,
  steps        TEXT NOT NULL,
  policy       TEXT NOT NULL CHECK (policy IN ('auto', 'draft', 'human')),
  team_key     TEXT,
  priority     TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent', 'high', 'normal', 'low')),
  holding      TEXT,
  completes_with TEXT,
  -- JSON arrays: the channels it runs on (empty: every channel) and up to five suggested openers
  channels     TEXT NOT NULL DEFAULT '[]',
  openers      TEXT NOT NULL DEFAULT '[]',
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE assistant_turns (
  id              INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  outcome         TEXT NOT NULL CHECK (outcome IN ('replied', 'drafted', 'handed_off', 'blocked', 'skipped', 'failed', 'opted_out')),
  scenario_key    TEXT,
  policy          TEXT,
  language        TEXT,
  -- JSON: the turn's steps, in order
  trace           TEXT NOT NULL,
  tokens_in       INTEGER,
  tokens_out      INTEGER,
  latency_ms      INTEGER
);
CREATE INDEX assistant_turns_conversation ON assistant_turns (conversation_id, id);

CREATE TABLE draft_actions (
  id          INTEGER PRIMARY KEY,
  message_id  INTEGER NOT NULL,
  seq         INTEGER NOT NULL,
  name        TEXT NOT NULL,
  -- JSON, as the action's schema validated it
  input       TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('proposed', 'done', 'failed', 'dropped')),
  result_code TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (message_id, seq)
);
