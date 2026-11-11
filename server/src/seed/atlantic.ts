// The Atlantic Dental install seed (FD-6): the practice's staff, added once per install when INSTALL_PROFILE=atlantic.
// The only place real staff names appear; emails and phone numbers are fictional. No PINs or passwords are set here.

import type { StaffRole } from '../contracts.js';
import { nowIso, type Db } from '../db/index.js';
import type { Env } from '../env.js';
import { seedAtlanticSetup } from './atlanticSetup.js';

export interface SeedMember {
  first_name: string;
  last_name: string;
  role: StaffRole;
  title: string;
  email: string;
  whatsapp: string;
}

/** Exported so tests compare against it instead of spelling real names out. */
export const ATLANTIC_STAFF: readonly SeedMember[] = [
  { first_name: 'Benita', last_name: '', role: 'admin', title: 'Office manager', email: 'benita@example.com', whatsapp: '+16025550101' },
  { first_name: 'Dr.', last_name: 'Ashtiani', role: 'admin', title: 'Dentist (owner)', email: 'dr.ashtiani@example.com', whatsapp: '+16025550102' },
  { first_name: 'Erika', last_name: 'Sales', role: 'staff', title: 'Hygienist (RDH)', email: 'erika.sales@example.com', whatsapp: '+16025550103' },
  { first_name: 'Jordan', last_name: 'Lee', role: 'staff', title: 'Front desk', email: 'jordan.lee@example.com', whatsapp: '+16025550104' },
];

/** A seed entry that was not inserted: its index in ATLANTIC_STAFF and the member already holding its email or number. */
export interface SeedSkip {
  index: number;
  holder_id: number;
  by: 'email' | 'number';
}

/** Set in the seed's own transaction: once present, the seed never runs again, whatever the staff rows now hold. */
export const ATLANTIC_SEED_KEY = 'seed.atlantic_staff';

/** What a seed run did. Ids and indexes only, so the boot log can carry it without a name or a number. */
export interface SeedReport {
  created: number;
  skipped: SeedSkip[];
}

/**
 * On an install's first run, adds each Atlantic staff member whose email (in any case) is not there yet; a member already
 * present is left exactly as it is. Later runs do nothing, so a member an admin renumbered or re-addressed is never
 * added a second time.
 */
export function seedAtlanticStaff(db: Db): SeedReport {
  // IMMEDIATE takes the write lock before the ledger is read: a second process booting on the same file waits for the
  // first one's seed (busy_timeout) and then sees its ledger, instead of failing with SQLITE_BUSY on its first insert.
  const seed = db.transaction((t: Db): SeedReport => {
    if (t.prepare('SELECT 1 FROM settings WHERE key = ?').get(ATLANTIC_SEED_KEY) !== undefined) return { created: 0, skipped: [] };
    const byEmail = t.prepare('SELECT id FROM agents WHERE lower(email) = lower(?)').pluck();
    const byNumber = t.prepare('SELECT id FROM agents WHERE whatsapp = ?').pluck();
    // DO NOTHING also covers a seed number some other member already uses: boot must not fail over it, and the holder
    // must never take the seed entry's role or title.
    const insert = t.prepare(
      `INSERT INTO agents (first_name, last_name, email, whatsapp, role, title, categories, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '[]', 1, ?) ON CONFLICT DO NOTHING`,
    );
    const report: SeedReport = { created: 0, skipped: [] };
    ATLANTIC_STAFF.forEach((m, index) => {
      const emailHolder = byEmail.get(m.email) as number | undefined;
      if (emailHolder !== undefined) {
        report.skipped.push({ index, holder_id: emailHolder, by: 'email' });
        return;
      }
      if (insert.run(m.first_name, m.last_name, m.email, m.whatsapp, m.role, m.title, nowIso()).changes > 0) {
        report.created += 1;
        return;
      }
      const numberHolder = byNumber.get(m.whatsapp) as number | undefined;
      // The email was free, so the conflict was the number; -1 would mean neither, which the indexes rule out.
      report.skipped.push({ index, holder_id: numberHolder ?? -1, by: 'number' });
    });
    t.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run(ATLANTIC_SEED_KEY, JSON.stringify(nowIso()));
    return report;
  });
  return seed.immediate(db);
}

/**
 * The Atlantic install (FD-33): FD-6's staff, then the practice's setup (teams, assistant, scenarios, callback hours), in one
 * transaction begun IMMEDIATE. better-sqlite3 runs a transaction function called inside another as a savepoint, so the
 * parts' own transactions nest. Returns the staff report: that is what the boot log reads.
 */
export function seedAtlanticInstall(db: Db): SeedReport {
  const install = db.transaction((t: Db): SeedReport => {
    const staff = seedAtlanticStaff(t);
    seedAtlanticSetup(t);
    return staff;
  });
  return install.immediate(db);
}

/** The boot step: runs the seed of the configured install profile; `none` seeds nothing. */
export function seedInstallProfile(db: Db, profile: Env['INSTALL_PROFILE']): SeedReport {
  return profile === 'atlantic' ? seedAtlanticInstall(db) : { created: 0, skipped: [] };
}
