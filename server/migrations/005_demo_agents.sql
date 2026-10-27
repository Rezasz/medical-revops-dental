-- LD-28: demo agents, so Reports can be shown with demo leads handed over and worked. They are stored inactive and
-- without a PIN, never receive WhatsApp, are never picked for a real lead, and are removed with the demo leads.
ALTER TABLE agents ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
