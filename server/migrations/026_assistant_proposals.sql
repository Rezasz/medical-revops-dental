-- The ⌘K assistant's proposals (FD-60, spec §6.6): a change the assistant proposed, waiting for its maker's OK. Code
-- builds and dry-runs each one; only the maker's tap with the row's signed token runs it, once. `args` is the canonical
-- JSON of exactly what runs (code picks every recipient); `preview` is what the card shows. `expires_ms` is real time,
-- never demo time. A row left `running` by a crash is never run again.
CREATE TABLE assistant_proposals (
  id          INTEGER PRIMARY KEY,
  -- 'staff:<id>' | 'owner'
  user_key    TEXT NOT NULL,
  kind        TEXT NOT NULL,
  -- canonical JSON
  args        TEXT NOT NULL,
  args_hash   TEXT NOT NULL,
  -- JSON the card shows
  preview     TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'failed', 'declined', 'expired')),
  outcome     TEXT,
  error       TEXT,
  -- real ms
  expires_ms  INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  decided_at  TEXT
);
CREATE INDEX assistant_proposals_user_state ON assistant_proposals (user_key, state);
CREATE INDEX assistant_proposals_created ON assistant_proposals (created_at);
