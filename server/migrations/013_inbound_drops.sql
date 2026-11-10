-- FD-22: inbound messages dropped before anything was stored (spec §6.3). In fictional-data mode a WhatsApp message
-- from a number off the demo allowlist leaves only a count per practice day, channel and reason: there is no column
-- for a number, a name or any content, so none can be kept.
CREATE TABLE inbound_drops (
  day     TEXT NOT NULL,
  channel TEXT NOT NULL,
  reason  TEXT NOT NULL,
  count   INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY (day, channel, reason)
);
