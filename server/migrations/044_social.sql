-- FD-77: the practice's social accounts (spec §6.9 Connected accounts), the inbox threads that came from them (comments
-- and DMs), and what the app published to them. Times are written by the code: the accounts' sync time from real time,
-- routed_at and the posts' times from the practice clock. The handle and an author's display name are the networks'
-- public words.

CREATE TABLE social_accounts (
  id           TEXT PRIMARY KEY,
  network      TEXT NOT NULL,
  handle       TEXT NOT NULL,
  name         TEXT NOT NULL,
  connected    INTEGER NOT NULL,
  followers    INTEGER NOT NULL DEFAULT 0,
  auto_publish INTEGER NOT NULL DEFAULT 0,
  route_inbox  INTEGER NOT NULL DEFAULT 0,
  -- the networks' change sequences the inbox sync resumes after; NULL until routing is on and the first sync ran
  comments_seq INTEGER,
  messages_seq INTEGER,
  -- when routing last went on (a connected account's first mirror, a reconnect, or the toggle), on the practice clock;
  -- a DM older than it is history: imported, with no assistant turn
  routed_at    TEXT,
  synced_at    TEXT NOT NULL
);

CREATE TABLE social_threads (
  conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id),
  account_id      TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('dm', 'comment')),
  -- the user's id for a DM; the top-level comment's id for a comment thread
  external_ref    TEXT NOT NULL,
  post_id         TEXT,
  author_name     TEXT NOT NULL,
  hidden          INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, kind, external_ref)
);

-- An item deleted in drafting takes its failed attempts with it (a publish-time hit can send a failed item back); one that
-- holds a published or posting row is never deleted (content/store.ts), so the record of a public post stays.
CREATE TABLE social_posts (
  item_id    INTEGER NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('posting', 'published', 'failed')),
  post_id    TEXT,
  url        TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (item_id, account_id)
);
CREATE INDEX social_posts_state ON social_posts (state, updated_at);
