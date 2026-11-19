-- FD-171: answers learned from past chats. A scan reads a staff member's reply to a patient and the patient messages
-- before it, and the model rewrites the exchange as a general question and answer with nothing about the patient. Code
-- then refuses one that still carries a name, a number, an email or a guardrail hit. A suggestion counts only once a
-- staff member approves it (edited or not): the approved ones are rebuilt into one knowledge document the assistant
-- searches. Each reply is read once: a reply the model passed over, or code refused, is stored as 'skipped' with no
-- text, so no scan reads it again. A demo reset keeps the answers, as practice knowledge, and drops only their link to
-- the chat they came from. Questions and answers never reach the logs or an audit detail.
CREATE TABLE chat_answers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER REFERENCES conversations (id) ON DELETE SET NULL,
  -- the staff reply the answer came from; NULL once a demo reset cleared it
  message_id      INTEGER UNIQUE REFERENCES conversation_messages (id) ON DELETE SET NULL,
  state           TEXT NOT NULL CHECK (state IN ('suggested', 'approved', 'dismissed', 'skipped')),
  question        TEXT NOT NULL,
  answer          TEXT NOT NULL,
  decided_by      INTEGER REFERENCES agents (id),
  decided_at      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  CHECK (state = 'skipped' OR (question <> '' AND answer <> '')),
  CHECK ((state IN ('approved', 'dismissed')) = (decided_at IS NOT NULL))
);
CREATE INDEX chat_answers_state ON chat_answers (state, id);
