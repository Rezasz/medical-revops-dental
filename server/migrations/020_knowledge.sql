-- FD-39: practice knowledge (spec §6.6 "Knowledge"). A document is pasted text, a text or Markdown file, or text pasted
-- from a PDF (FD-67's site sync adds 'website'); its body is chunked at save, and each chunk is indexed in a plain FTS5
-- table whose rowid is the chunk's id. The chunks' triggers keep the index: the insert reads the title from the
-- document, and a delete (also through the cascade from a document) removes the chunk's row. A title or body change
-- deletes the document's chunks and writes new ones in one transaction. Times are written by the code from the clock;
-- out of date is read from reviewed_at and review_every_days, never stored. Titles and bodies never reach the logs.
CREATE TABLE knowledge_docs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  title             TEXT NOT NULL,
  source            TEXT NOT NULL CHECK (source IN ('text', 'file', 'pdf', 'website')),
  source_name       TEXT,
  body              TEXT NOT NULL,
  body_sha          TEXT NOT NULL, -- hex SHA-256 of body as stored
  status            TEXT NOT NULL CHECK (status IN ('synced', 'processing')),
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  review_every_days INTEGER NOT NULL DEFAULT 180 CHECK (review_every_days IN (90, 180, 365)),
  reviewed_at       TEXT NOT NULL,
  read_at           TEXT,
  created_by        INTEGER REFERENCES agents (id), -- NULL: the owner or the install seed
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE knowledge_chunks (
  id      INTEGER PRIMARY KEY,
  doc_id  INTEGER NOT NULL REFERENCES knowledge_docs (id) ON DELETE CASCADE,
  seq     INTEGER NOT NULL,
  heading TEXT,
  body    TEXT NOT NULL,
  UNIQUE (doc_id, seq)
);

CREATE VIRTUAL TABLE knowledge_fts USING fts5(title, heading, body, tokenize = 'unicode61 remove_diacritics 2');

CREATE TRIGGER knowledge_chunks_index AFTER INSERT ON knowledge_chunks
BEGIN
  INSERT INTO knowledge_fts (rowid, title, heading, body)
  VALUES (new.id, (SELECT title FROM knowledge_docs WHERE id = new.doc_id), new.heading, new.body);
END;

CREATE TRIGGER knowledge_chunks_unindex AFTER DELETE ON knowledge_chunks
BEGIN
  DELETE FROM knowledge_fts WHERE rowid = old.id;
END;
