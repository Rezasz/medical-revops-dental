-- FD-11: the integrations store (spec §6.2). One row per LLM, channel or connector integration; its secrets live
-- sealed (AES-256-GCM under SETTINGS_KEY) in integration_secrets and are never returned by the API.
CREATE TABLE integrations (
  -- AUTOINCREMENT: an id is part of every sealed value's aad and of the audit target, so it never names a second
  -- integration, even after the highest one is deleted.
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  kind              TEXT NOT NULL CHECK (kind IN ('llm', 'channel', 'connector')),
  provider          TEXT NOT NULL,
  role              TEXT,
  name              TEXT NOT NULL UNIQUE,
  config            TEXT NOT NULL DEFAULT '{}',
  enabled           INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'ok', 'error')),
  last_tested_at    TEXT,
  last_error_class  TEXT,
  last_test_summary TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
-- At most one enabled connector or channel holds a role; the store relies on this index, so two admins enabling at
-- once cannot both win.
CREATE UNIQUE INDEX integrations_one_enabled_per_role ON integrations (kind, role)
WHERE kind IN ('connector', 'channel') AND enabled = 1;

CREATE TABLE integration_secrets (
  integration_id INTEGER NOT NULL REFERENCES integrations (id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  -- 'v1:' + iv:ciphertext:tag (base64url), sealed with aad `integration:<id>:<name>`
  sealed         TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (integration_id, name)
);
