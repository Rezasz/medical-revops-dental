-- LD-19: one row per browser that turned notifications on. The owner comes from the session that subscribed.
CREATE TABLE push_subscriptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('admin', 'agent')),
  agent_id    INTEGER REFERENCES agents(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((role = 'admin' AND agent_id IS NULL) OR (role = 'agent' AND agent_id IS NOT NULL))
);
CREATE INDEX push_subscriptions_owner ON push_subscriptions (role, agent_id);
