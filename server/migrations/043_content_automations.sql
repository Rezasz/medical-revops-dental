-- FD-76: the content automations (spec §6.9 Content > Automations). Each automation is off until an admin switches it on;
-- `on_since` is the practice time it was switched on, cleared when it is switched off, so a later switch-on never
-- back-fills the time it was off. Times are written by the code, from the practice clock.

CREATE TABLE content_automations (
  key         TEXT PRIMARY KEY,
  enabled     INTEGER NOT NULL DEFAULT 0,
  on_since    TEXT,
  last_run_at TEXT,
  last_error  TEXT,
  made_total  INTEGER NOT NULL DEFAULT 0
);

-- The claim: one item per source, ever. `item_id` is NULL for a source claimed with nothing made, and when staff delete
-- the draft (ON DELETE SET NULL: a delete must never fail on the claim, and the source stays claimed).
CREATE TABLE content_automation_runs (
  automation TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  item_id    INTEGER REFERENCES content_items(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (automation, source_ref)
);
