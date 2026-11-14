-- FD-83: the tools each MCP connector's server lists, as the last Sync found them, and whether the app may call each
-- one. A connector with no rows has never been synced: every tool its role contract names is then allowed, so the mock
-- connectors seeded at boot keep working. A tool outside the contract is stored with allowed = 0 and stays so.
-- A contract tool the server stops listing keeps its row with listed = 0, so an admin's block outlives the gap; it counts
-- as missing until the server lists it again.

CREATE TABLE integration_tools (
  integration_id INTEGER NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  in_contract INTEGER NOT NULL CHECK (in_contract IN (0, 1)),
  schema_ok INTEGER NOT NULL CHECK (schema_ok IN (0, 1)),
  allowed INTEGER NOT NULL CHECK (allowed IN (0, 1)),
  synced_at TEXT NOT NULL,
  listed INTEGER NOT NULL DEFAULT 1 CHECK (listed IN (0, 1)),
  PRIMARY KEY (integration_id, tool),
  -- The app has no code that calls a tool outside the contract, so the store never lets one be allowed.
  CHECK (in_contract = 1 OR allowed = 0)
);

-- One enabled key per provider (FD-83): the store holds the rule, as integrations_one_enabled_per_role does for roles,
-- so it holds across connections. An install that already has two enabled rows of one provider keeps enabled the one
-- the model calls use (llmKeyFor: the lowest id with its api_key set, else the lowest id); the others are turned off.
UPDATE integrations SET enabled = 0
WHERE kind = 'llm' AND enabled = 1 AND id <> (
  SELECT i.id FROM integrations i
  WHERE i.kind = 'llm' AND i.enabled = 1 AND i.provider = integrations.provider
  ORDER BY EXISTS (SELECT 1 FROM integration_secrets s WHERE s.integration_id = i.id AND s.name = 'api_key') DESC, i.id
  LIMIT 1
);

CREATE UNIQUE INDEX integrations_one_enabled_llm_per_provider ON integrations (provider) WHERE kind = 'llm' AND enabled = 1;
