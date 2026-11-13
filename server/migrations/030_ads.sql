-- Paid ads (FD-73, spec §6.9 "Campaigns · Paid ads" and §6.3 speed-to-lead): one row per lead a platform sent, keyed by
-- the platform's own lead id on its connector, so the webhook and the reconcile store it once. The row holds ids, states
-- and what the text needs to greet the lead after a restart: `greeting_name` is texts.ts's greetingName of the first name
-- (NULL when it does not read as one name) and `locale` the lead's language. The full name and the message live in the
-- conversation's private note, never here. `web_request_id` is
-- FD-69's request the speed-to-lead text answers. `late` is a lead the reconcile found more than 10 minutes after the
-- platform took it: it opens its request for staff, and gets no automatic text (PM consult 53). Times are written from
-- the clock (practice time). The reconcile's
-- cursor is the setting `ads_leads_cursor` (an ISO time), written by the code.
CREATE TABLE ad_leads (
  id              INTEGER PRIMARY KEY,
  connector_id    INTEGER NOT NULL REFERENCES integrations (id),
  external_id     TEXT NOT NULL,
  campaign_id     TEXT NOT NULL,
  platform        TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('received', 'texted', 'blocked', 'failed', 'no_contact', 'late')),
  conversation_id INTEGER REFERENCES conversations (id),
  web_request_id  INTEGER,
  attempts        INTEGER NOT NULL DEFAULT 0,
  received_at     TEXT NOT NULL,
  texted_at       TEXT,
  greeting_name   TEXT,
  locale          TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'es')),
  UNIQUE (connector_id, external_id)
);
