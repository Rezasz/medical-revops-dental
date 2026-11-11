-- FD-32: staff callbacks (spec §11.1). The times a money hand-off offered the patient, and the callbacks booked from a
-- pick (or by staff, FD-65), each with its team's operations item. Times are written by the code from the clock. The
-- phone is the number to call, kept here so the team's item and the Dentrix note never need the conversation's address.
CREATE TABLE callback_offers (
  id              INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  team_key        TEXT NOT NULL,
  -- JSON array of 1–2 ISO times, in the order offered
  slots           TEXT NOT NULL,
  lang            TEXT NOT NULL,
  phone           TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open', 'picked', 'expired', 'replaced')),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX callback_offers_conversation ON callback_offers (conversation_id, state);

CREATE TABLE callbacks (
  id                 INTEGER PRIMARY KEY,
  -- null: a staff call back (FD-65)
  offer_id           INTEGER UNIQUE REFERENCES callback_offers (id),
  source             TEXT NOT NULL DEFAULT 'offer' CHECK (source IN ('offer', 'staff')),
  -- the patient's conversation
  conversation_id    INTEGER NOT NULL REFERENCES conversations (id),
  -- the team's operations item
  item_id            INTEGER NOT NULL REFERENCES conversations (id),
  team_key           TEXT NOT NULL,
  at                 TEXT NOT NULL,
  patient_id         TEXT,
  phone              TEXT NOT NULL,
  state              TEXT NOT NULL CHECK (state IN ('booked', 'done')),
  outcome            TEXT CHECK (outcome IN ('reached', 'no_answer', 'voicemail', 'wrong_number', 'cancelled')),
  note_state         TEXT NOT NULL CHECK (note_state IN ('none', 'pending', 'written')),
  outcome_note_state TEXT NOT NULL DEFAULT 'none' CHECK (outcome_note_state IN ('none', 'pending', 'written')),
  done_by            INTEGER REFERENCES agents (id),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX callbacks_team_at ON callbacks (team_key, at);
