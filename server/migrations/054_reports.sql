-- FD-79: the Reports page reads the event and message tables by time. Each index serves one read, and is checked by
-- reports/indexes.test.ts.

-- The owner's list reads are audited at most once per ten minutes (inbox/actions.ts recordListRead, FD-100's review m3):
-- that read looks the action up by its time, and without this it scans the whole log.
CREATE INDEX audit_log_action_at ON audit_log (action, at);
-- Episodes start at a `created` or `reopened` event in a range.
CREATE INDEX conversation_events_type_at ON conversation_events (type, at);
-- Messages in a range, for the first replies and who handled an episode.
CREATE INDEX conversation_messages_created ON conversation_messages (created_at);
