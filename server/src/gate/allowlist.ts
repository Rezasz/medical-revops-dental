// The demo WhatsApp allowlist (spec §6.3): in fictional-data mode the gate sends a WhatsApp message only to a number
// listed here, and FD-22 drops inbound WhatsApp from any other. Numbers are E.164; callers pass them normalised.

import type { DemoAllowlistEntry } from '../contracts.js';
import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';

export function isDemoAllowlisted(db: Db, phone: string): boolean {
  return db.prepare('SELECT 1 FROM demo_allowlist WHERE phone = ?').get(phone) !== undefined;
}

export function listDemoAllowlist(db: Db): DemoAllowlistEntry[] {
  return db.prepare('SELECT phone, label, added_at FROM demo_allowlist ORDER BY phone').all() as DemoAllowlistEntry[];
}

/** `added_by` is the staff member's id; the owner has no staff row, so null. */
export function addToDemoAllowlist(db: Db, entry: { phone: string; label: string }, addedBy: number | null): 'added' | 'exists' {
  const info = db
    .prepare('INSERT INTO demo_allowlist (phone, label, added_by, added_at) VALUES (?, ?, ?, ?) ON CONFLICT (phone) DO NOTHING')
    .run(entry.phone, entry.label, addedBy, nowIso());
  return info.changes === 1 ? 'added' : 'exists';
}

export function removeFromDemoAllowlist(db: Db, phone: string): boolean {
  return db.prepare('DELETE FROM demo_allowlist WHERE phone = ?').run(phone).changes === 1;
}
