-- LD-26: demo leads, made up to show the app with the real inventory. They are never sent to WhatsApp,
-- Bitrix or push, stay out of reports, and can be removed again.
ALTER TABLE leads ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));

-- History stays append-only for every real lead; only a demo lead's events may be deleted (with the lead).
DROP TRIGGER lead_events_no_delete;
CREATE TRIGGER lead_events_no_delete BEFORE DELETE ON lead_events
WHEN (SELECT demo FROM leads WHERE id = OLD.lead_id) IS NOT 1
BEGIN SELECT RAISE(ABORT, 'lead_events is append-only'); END;
