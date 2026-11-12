-- Treatment reasons (FD-49, spec §6.6 "Treatment reasons"): why a patient has not scheduled a treatment plan, one row
-- each time someone records it. The latest row per plan is its current reason; nothing is edited or removed, so the
-- acceptance funnel can be trusted. `no_response` is never written: the funnel derives it. `follow_up_on` is a practice
-- date (spouse and wait only). Ids and codes only: no name, no message text. Times come from the practice clock.
CREATE TABLE treatment_reasons (
  id                   INTEGER PRIMARY KEY,
  patient_id           TEXT NOT NULL,
  plan_id              TEXT NOT NULL,
  reason               TEXT NOT NULL CHECK (reason IN ('cost', 'fear', 'timing', 'insurance', 'spouse', 'wait', 'second_opinion')),
  follow_up_on         TEXT CHECK (follow_up_on IS NULL OR follow_up_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  source               TEXT NOT NULL CHECK (source IN ('assistant', 'staff')),
  actor_kind           TEXT NOT NULL,
  actor_id             INTEGER,
  conversation_id      INTEGER,
  run_id               INTEGER,
  task_conversation_id INTEGER,
  at                   TEXT NOT NULL
);
CREATE INDEX treatment_reasons_plan ON treatment_reasons (plan_id, at);
CREATE INDEX treatment_reasons_patient ON treatment_reasons (patient_id);

CREATE TRIGGER treatment_reasons_no_update BEFORE UPDATE ON treatment_reasons
BEGIN
  SELECT RAISE(ABORT, 'treatment_reasons is append-only');
END;

CREATE TRIGGER treatment_reasons_no_delete BEFORE DELETE ON treatment_reasons
BEGIN
  SELECT RAISE(ABORT, 'treatment_reasons is append-only');
END;
