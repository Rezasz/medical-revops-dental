import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { ATLANTIC_SEED_KEY, ATLANTIC_STAFF, seedAtlanticStaff, seedInstallProfile } from './atlantic.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

const staffRows = (t: TmpDb) =>
  t.db
    .prepare('SELECT first_name, last_name, email, whatsapp, role, title, active, pin_hash, password_hash FROM agents ORDER BY id')
    .all() as Record<string, unknown>[];

const wholeRow = (t: TmpDb, id: number) => t.db.prepare('SELECT * FROM agents WHERE id = ?').get(id);

describe('the Atlantic install seed', () => {
  it('holds two admins and two staff, on fictional addresses and numbers', () => {
    expect(ATLANTIC_STAFF.map((m) => m.role)).toEqual(['admin', 'admin', 'staff', 'staff']);
    for (const m of ATLANTIC_STAFF) {
      expect(m.email).toMatch(/^[a-z.]+@example\.com$/);
      expect(m.whatsapp).toMatch(/^\+160255501\d\d$/);
    }
  });

  it('seeds the four staff once', () => {
    tmp = tmpDb();
    expect(seedAtlanticStaff(tmp.db)).toEqual({ created: 4, skipped: [] });
    expect(seedAtlanticStaff(tmp.db)).toEqual({ created: 0, skipped: [] });
    const rows = staffRows(tmp);
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => [r.first_name, r.last_name, r.email, r.role, r.title, r.whatsapp])).toEqual(
      ATLANTIC_STAFF.map((m) => [m.first_name, m.last_name, m.email, m.role, m.title, m.whatsapp]),
    );
    // Active, and no credentials: PINs and passwords are issued later, never by the seed.
    for (const r of rows) expect(r).toMatchObject({ active: 1, pin_hash: null, password_hash: null });
  });

  it('matches an existing member by email in any case, and leaves them as they are', () => {
    tmp = tmpDb();
    const holder = seedAgent(tmp.db, {
      first_name: 'Benny',
      last_name: 'B',
      email: ATLANTIC_STAFF[0]!.email.toUpperCase(),
      whatsapp: '+16025550199',
      role: 'staff',
    });
    const before = wholeRow(tmp, holder.id);
    expect(seedAtlanticStaff(tmp.db)).toEqual({ created: 3, skipped: [{ index: 0, holder_id: holder.id, by: 'email' }] });
    expect(wholeRow(tmp, holder.id)).toEqual(before);
  });

  it("a seed member whose number is taken is skipped, and the holder's role, title and email are unchanged", () => {
    tmp = tmpDb();
    // An admin entry, so an upsert on the number would show up as a promotion.
    const taken = ATLANTIC_STAFF.findIndex((m) => m.role === 'admin');
    const holder = seedAgent(tmp.db, {
      first_name: 'Ondine',
      last_name: 'Varga',
      email: 'ondine.varga@example.com',
      whatsapp: ATLANTIC_STAFF[taken]!.whatsapp,
      role: 'staff',
      title: 'Billing',
    });
    const before = wholeRow(tmp, holder.id);
    expect(before).toMatchObject({ role: 'staff', title: 'Billing', email: 'ondine.varga@example.com' });

    expect(seedAtlanticStaff(tmp.db)).toEqual({ created: 3, skipped: [{ index: taken, holder_id: holder.id, by: 'number' }] });
    expect(wholeRow(tmp, holder.id)).toEqual(before);
    expect(staffRows(tmp).map((r) => r.email)).toEqual([
      'ondine.varga@example.com',
      ...ATLANTIC_STAFF.filter((_, i) => i !== taken).map((m) => m.email),
    ]);
  });

  it('runs once per install: after an admin changes a seeded member\'s email and number, running it again creates nobody', () => {
    tmp = tmpDb();
    expect(seedAtlanticStaff(tmp.db)).toMatchObject({ created: 4 });
    const ledger = () => tmp!.db.prepare(`SELECT COUNT(*) FROM settings WHERE key = 'seed.atlantic_staff'`).pluck().get();
    expect(ledger()).toBe(1);

    const last = ATLANTIC_STAFF[ATLANTIC_STAFF.length - 1]!;
    const id = tmp.db.prepare('SELECT id FROM agents WHERE email = ?').pluck().get(last.email) as number;
    tmp.db.prepare('UPDATE agents SET email = ?, whatsapp = ? WHERE id = ?').run('desk.two@example.com', '+16025550188', id);
    const before = tmp.db.prepare('SELECT * FROM agents ORDER BY id').all();

    expect(seedAtlanticStaff(tmp.db)).toEqual({ created: 0, skipped: [] });
    expect(seedInstallProfile(tmp.db, 'atlantic')).toEqual({ created: 0, skipped: [] });
    expect(tmp.db.prepare('SELECT * FROM agents ORDER BY id').all()).toEqual(before);
    expect(ledger()).toBe(1);
  });

  it("a seed that meets another process's open seed waits, then adds nobody", async () => {
    tmp = tmpDb();
    // Plain JavaScript on the server's own better-sqlite3: another process booting on the same file. It takes the write
    // lock, writes the ledger key, tells the test, holds the lock for 200 ms and commits.
    const worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const Database = require(workerData.driver);
       const db = new Database(workerData.file);
       db.pragma('busy_timeout = 5000');
       db.exec('BEGIN IMMEDIATE');
       db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(workerData.key, JSON.stringify('other process'));
       parentPort.postMessage('holding');
       setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);`,
      { eval: true, workerData: { driver: createRequire(import.meta.url).resolve('better-sqlite3'), file: tmp.file, key: ATLANTIC_SEED_KEY } },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        worker.once('message', () => resolve());
        worker.once('error', reject);
      });
      let report: unknown;
      expect(() => {
        report = seedInstallProfile(tmp!.db, 'atlantic');
      }).not.toThrow();
      expect(report).toEqual({ created: 0, skipped: [] });
      expect(staffRows(tmp)).toEqual([]);
    } finally {
      await worker.terminate();
    }
  });

  it('only the atlantic profile seeds', () => {
    tmp = tmpDb();
    expect(seedInstallProfile(tmp.db, 'none')).toEqual({ created: 0, skipped: [] });
    expect(staffRows(tmp)).toEqual([]);
    expect(seedInstallProfile(tmp.db, 'atlantic')).toEqual({ created: 4, skipped: [] });
    expect(seedInstallProfile(tmp.db, 'atlantic')).toEqual({ created: 0, skipped: [] });
    expect(staffRows(tmp)).toHaveLength(4);
  });
});
