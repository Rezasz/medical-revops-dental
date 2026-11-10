// The count of inbound messages dropped before anything was stored (spec §6.3): in fictional-data mode, WhatsApp from a
// number off the demo allowlist. A count per practice day, channel and reason is the only trace such a message leaves.

import type { Channel, DropReason, InboundDropDay } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { LocalDate } from '../lib/time.js';

export type { DropReason } from '../contracts.js';

export function countDrop(db: Db, channel: Channel, reason: DropReason, day: LocalDate): void {
  db.prepare(
    `INSERT INTO inbound_drops (day, channel, reason, count) VALUES (?, ?, ?, 1)
     ON CONFLICT (day, channel, reason) DO UPDATE SET count = count + 1`,
  ).run(day, channel, reason);
}

/** The days from `sinceDay` on, oldest first. */
export function listDrops(db: Db, sinceDay: LocalDate): InboundDropDay[] {
  return db
    .prepare('SELECT day, channel, reason, count FROM inbound_drops WHERE day >= ? ORDER BY day, channel, reason')
    .all(sinceDay) as InboundDropDay[];
}
