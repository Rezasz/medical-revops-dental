-- FD-18: the mini CRM's local mirror of Dentrix (spec §6.8 "Sync", §6.4). Only server/src/crm/store.ts writes these
-- tables, from the pms connector; nothing is edited here. No visit notes, patient notes, documents or waitlist are
-- kept: those are fetched live where needed. Every time column is written by the code from the clock.
CREATE TABLE crm_patients (
  id                     TEXT PRIMARY KEY,
  first_name             TEXT NOT NULL,
  last_name              TEXT NOT NULL,
  date_of_birth          TEXT NOT NULL,
  phone                  TEXT,
  email                  TEXT,
  household_id           TEXT,
  preferred_channel      TEXT NOT NULL,
  preferred_language     TEXT NOT NULL,
  contact_sms            INTEGER NOT NULL,
  contact_email          INTEGER NOT NULL,
  contact_phone          INTEGER NOT NULL,
  insurance_carrier      TEXT,
  insurance_plan_type    TEXT CHECK (insurance_plan_type IN ('ppo', 'hmo', 'ahcccs', 'va')),
  insurance_member_last4 TEXT,
  recall_type            TEXT,
  recall_due             TEXT,
  last_visit             TEXT,
  medical_alert          INTEGER NOT NULL,
  status                 TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
  pms_created_at         TEXT NOT NULL,
  pms_updated_at         TEXT NOT NULL,
  open_treatment_count   INTEGER NOT NULL DEFAULT 0,
  open_treatment_cents   INTEGER NOT NULL DEFAULT 0,
  -- first name, last name, phone digits and email, lower-cased with accents removed
  search                 TEXT NOT NULL,
  synced_at              TEXT NOT NULL
);
CREATE INDEX crm_patients_phone ON crm_patients (phone);
CREATE INDEX crm_patients_email ON crm_patients (email);
CREATE INDEX crm_patients_last_name ON crm_patients (last_name);
CREATE INDEX crm_patients_recall_due ON crm_patients (recall_due);

CREATE TABLE crm_appointments (
  id             TEXT PRIMARY KEY,
  patient_id     TEXT NOT NULL,
  provider_id    TEXT NOT NULL,
  date           TEXT NOT NULL,
  start          TEXT NOT NULL,
  end            TEXT NOT NULL,
  type           TEXT NOT NULL,
  -- JSON array of CDT codes
  procedures     TEXT NOT NULL,
  status         TEXT NOT NULL,
  booked_by      TEXT NOT NULL,
  pms_updated_at TEXT NOT NULL,
  synced_at      TEXT NOT NULL
);
CREATE INDEX crm_appointments_patient_date ON crm_appointments (patient_id, date);
CREATE INDEX crm_appointments_date ON crm_appointments (date);

CREATE TABLE crm_treatment_plans (
  id         TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL,
  created_on TEXT NOT NULL,
  status     TEXT NOT NULL,
  -- JSON TreatmentItem[]
  items      TEXT NOT NULL,
  synced_at  TEXT NOT NULL
);
CREATE INDEX crm_treatment_plans_patient ON crm_treatment_plans (patient_id);

CREATE TABLE crm_balances (
  patient_id  TEXT PRIMARY KEY,
  as_of       TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  d0_30       INTEGER NOT NULL,
  d31_60      INTEGER NOT NULL,
  d61_90      INTEGER NOT NULL,
  d90_plus    INTEGER NOT NULL,
  synced_at   TEXT NOT NULL
);

CREATE TABLE crm_providers (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  kind      TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

CREATE TABLE crm_sync_state (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  last_seq         INTEGER,
  full_synced_at   TEXT,
  last_run_at      TEXT,
  last_run_kind    TEXT,
  last_ok_at       TEXT,
  last_error_class TEXT,
  -- JSON SyncResult counts
  last_counts      TEXT,
  synced_at        TEXT NOT NULL
);
