-- FD-94: macros (spec §6.11). An admin's canned replies and short action lists; any staff member applies one from the
-- inbox composer. `actions` is a JSON array of at most five steps (see contracts/macros.ts), checked by the store before it
-- is written. A label or team an action names is a key, so one deleted later makes the macro stale until an admin fixes it.
CREATE TABLE macros (
  id         INTEGER PRIMARY KEY,
  title      TEXT NOT NULL UNIQUE,
  body       TEXT NOT NULL DEFAULT '',
  actions    TEXT NOT NULL DEFAULT '[]',
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
