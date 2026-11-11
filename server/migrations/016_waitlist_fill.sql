-- FD-31: waitlist and cancellation fill (spec §6.7). A fill is one freed time being offered; an offer is one text to
-- one waitlist entry's patient. The waitlist itself lives in Dentrix. Times are written by the code from the clock.
CREATE TABLE waitlist_fills (
  id                    INTEGER PRIMARY KEY,
  -- 'appt:<appointment_id>' for a cancelled visit, 'gap:<date>:<provider_id>:<start>' for open time (FD-60)
  ref                   TEXT NOT NULL UNIQUE,
  -- the cancelled visit and the patient who cancelled; both null for open time
  appointment_id        TEXT,
  patient_id            TEXT,
  date                  TEXT NOT NULL,
  start                 TEXT NOT NULL,
  end                   TEXT NOT NULL,
  provider_id           TEXT NOT NULL,
  type                  TEXT NOT NULL,
  state                 TEXT NOT NULL CHECK (state IN ('offering', 'filled', 'unfilled')),
  -- when unfilled: no_match, too_late, taken_elsewhere or no_pms
  reason                TEXT,
  -- the round being offered (0 before the first)
  round                 INTEGER NOT NULL DEFAULT 0,
  -- set while the round is still being sent: it is resumed by the first sweep at or after this time
  retry_at              TEXT,
  booked_appointment_id TEXT,
  entry_removed         INTEGER NOT NULL DEFAULT 0,
  -- FD-60: JSON array of the waitlist entry ids a person approved, which limit round one; null for every candidate
  entries               TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX waitlist_fills_state ON waitlist_fills (state, date);

CREATE TABLE waitlist_offers (
  -- never reused: the gate's client_ref is offer:<id>, and an offer the gate held back is deleted and made again
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  fill_id         INTEGER NOT NULL REFERENCES waitlist_fills (id),
  entry_id        TEXT NOT NULL,
  patient_id      TEXT NOT NULL,
  conversation_id INTEGER REFERENCES conversations (id),
  round           INTEGER NOT NULL,
  -- the candidate's place in the fill's ranking when it was offered, from 1
  rank            INTEGER NOT NULL,
  -- JSON Slot: the time offered, with its room and block, and the visit type it was found for (the entry's)
  slot            TEXT NOT NULL,
  -- the patient's later visit of that type that a YES moves; null for a new booking
  moves           TEXT,
  lang            TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('sent', 'accepted', 'declined', 'taken', 'expired', 'blocked', 'failed')),
  expires_at      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (fill_id, entry_id)
);
CREATE INDEX waitlist_offers_conversation ON waitlist_offers (conversation_id, state);
