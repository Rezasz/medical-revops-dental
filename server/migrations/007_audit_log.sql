-- FD-5: the audit log (spec §6.4, §6.12). Ids, keys and codes only; never patient details, typed passwords,
-- setting values or secrets. Append-only: rows are written by the server when the action happens and never changed.
CREATE TABLE audit_log (
  -- id > 0: in the REPLACE guard below NEW.id reads -1 for an auto id, so a stored row at 0 or less would refuse
  -- every later insert for good.
  id          INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
  at         TEXT NOT NULL,
  actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('staff', 'break_glass', 'system', 'assistant', 'anonymous')),
  actor_id    INTEGER,
  action      TEXT NOT NULL,
  target_kind TEXT,
  target_id   TEXT,
  detail      TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_target ON audit_log (target_kind, target_id);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
-- REPLACE (INSERT OR REPLACE, REPLACE INTO) removes the old row without firing DELETE triggers unless
-- recursive_triggers is on, so an insert that reuses an existing id is refused here.
CREATE TRIGGER audit_log_no_replace BEFORE INSERT ON audit_log
WHEN EXISTS (SELECT 1 FROM audit_log WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
