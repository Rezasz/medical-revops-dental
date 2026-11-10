-- FD-92: the Lead Desk leads core goes (spec §6.15): leads, their messages and events, and the playbooks. Staff,
-- sessions, settings, WhatsApp sessions, push subscriptions and every table from 007 on stay; none of them holds a
-- foreign key into the dropped tables. The runner wraps this file in one transaction, so it lands whole or not at all.

-- lead_events's append-only triggers go first, by name, so no later statement depends on DROP TABLE taking them along.
DROP TRIGGER IF EXISTS lead_events_no_update;
DROP TRIGGER IF EXISTS lead_events_no_delete;

-- Children before their parent: messages and lead_events reference leads, and foreign keys are on.
DROP TABLE lead_events;
DROP TABLE messages;
DROP TABLE leads;
DROP TABLE playbooks;

-- The settings only the leads core read: round-robin auto-assignment of new leads.
DELETE FROM settings WHERE key IN ('auto_assign_round_robin');
