-- LD-22: lead types the admin can add. A type is a playbook row; its key is what leads.category and
-- agents.categories hold. The three original types stay as built-ins (portal parsers map to them).

CREATE TABLE playbooks_new (
  category                  TEXT PRIMARY KEY CHECK (
                              length(category) BETWEEN 2 AND 30
                              AND category GLOB '[a-z]*'
                              AND category NOT GLOB '*[^a-z0-9_]*'),
  label                     TEXT NOT NULL,
  -- one line telling the AI when to choose this type
  when_to_use               TEXT NOT NULL DEFAULT '',
  active                    INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  built_in                  INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0, 1)),
  sort_order                INTEGER NOT NULL DEFAULT 100,
  system_prompt             TEXT NOT NULL,
  fields                    TEXT NOT NULL DEFAULT '[]',
  opening_message           TEXT NOT NULL,
  handover_message_to_lead  TEXT NOT NULL,
  agent_message_template    TEXT NOT NULL,
  updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO playbooks_new (category, label, when_to_use, active, built_in, sort_order, system_prompt, fields,
  opening_message, handover_message_to_lead, agent_message_template, updated_at)
SELECT
  category,
  CASE category WHEN 'offplan' THEN 'Off-plan' WHEN 'secondary' THEN 'Secondary' ELSE 'Rental' END,
  CASE category
    WHEN 'offplan' THEN 'Buying from a developer: a new or not yet finished project, often with a payment plan.'
    WHEN 'secondary' THEN 'Buying a ready, finished property from its current owner.'
    ELSE 'Renting a home or apartment, yearly or monthly.'
  END,
  1,
  1,
  CASE category WHEN 'offplan' THEN 1 WHEN 'secondary' THEN 2 ELSE 3 END,
  system_prompt, fields, opening_message, handover_message_to_lead, agent_message_template, updated_at
FROM playbooks;

DROP TABLE playbooks;
ALTER TABLE playbooks_new RENAME TO playbooks;

-- leads.category loses its fixed list. Add, copy, drop, rename keeps the table (and the rows that messages
-- and lead_events point at) in place; the column moves to the end, which nothing depends on.
ALTER TABLE leads ADD COLUMN category_new TEXT;
UPDATE leads SET category_new = category;
ALTER TABLE leads DROP COLUMN category;
ALTER TABLE leads RENAME COLUMN category_new TO category;
