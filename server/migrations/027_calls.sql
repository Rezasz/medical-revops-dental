-- Calls (FD-64, spec §6.10): one row per call on the practice's line, the record beside the voice thread. The thread
-- holds the words (its `call_turn` messages); this row holds only ids, codes and times. The floors are the thread's
-- highest message, event and assistant_turns ids when the call starts: the transcript is the thread's call_turn
-- messages after message_floor, up to message_ceiling (null while live). Times are written from the clock.
CREATE TABLE calls (
  id               INTEGER PRIMARY KEY,
  provider_call_id TEXT NOT NULL UNIQUE,
  -- manual: FD-84's hand-logged calls
  source           TEXT NOT NULL DEFAULT 'provider' CHECK (source IN ('provider', 'manual')),
  conversation_id  INTEGER NOT NULL REFERENCES conversations (id),
  direction        TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  after_hours      INTEGER NOT NULL DEFAULT 0,
  coverage         TEXT,
  state            TEXT NOT NULL CHECK (state IN ('ringing', 'in_progress', 'ended')),
  answered_by      TEXT CHECK (answered_by IN ('agent', 'desk', 'voicemail', 'person', 'machine')),
  handled_by       TEXT CHECK (handled_by IN ('agent', 'staff')),
  end_reason       TEXT CHECK (end_reason IN ('completed', 'no_answer', 'busy', 'failed', 'voicemail', 'lost')),
  outcome          TEXT CHECK (outcome IN ('booked', 'rescheduled', 'new_patient_booked', 'handed_off', 'urgent_handoff', 'voicemail', 'missed', 'no_answer', 'answered')),
  patient_id       TEXT,
  dial_message_id  INTEGER REFERENCES conversation_messages (id),
  message_floor    INTEGER NOT NULL,
  message_ceiling  INTEGER,
  event_floor      INTEGER NOT NULL,
  turn_floor       INTEGER NOT NULL,
  handoff_team     TEXT,
  handoff_via      TEXT,
  -- ids and codes only
  facts            TEXT NOT NULL DEFAULT '{}',
  -- [{ name, ok }]
  actions          TEXT NOT NULL DEFAULT '[]',
  started_at       TEXT NOT NULL,
  answered_at      TEXT,
  ended_at         TEXT,
  duration_s       INTEGER,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX calls_started ON calls (started_at);
CREATE INDEX calls_patient_started ON calls (patient_id, started_at);
CREATE INDEX calls_conversation ON calls (conversation_id, id);
-- One agent call per thread at a time.
CREATE UNIQUE INDEX calls_one_agent_call ON calls (conversation_id) WHERE state != 'ended' AND handled_by = 'agent';
