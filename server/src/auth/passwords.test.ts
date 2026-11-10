import bcrypt from 'bcryptjs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { setClockForTests } from '../lib/clock.js';
import {
  checkNewPassword,
  generateTemporaryPassword,
  hashPassword,
  PASSWORD_ALPHABET,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  verifyStaffPassword,
} from './passwords.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

describe('temporary passwords', () => {
  it('temporary passwords are 16 characters and differ', () => {
    const drawn = Array.from({ length: 200 }, () => generateTemporaryPassword());
    for (const pw of drawn) {
      expect(pw).toHaveLength(16);
      for (const ch of pw) expect(PASSWORD_ALPHABET).toContain(ch);
    }
    expect(new Set(drawn).size).toBe(drawn.length);
    // Nothing a reader could mistake for another character when an admin reads it out.
    for (const ambiguous of ['0', 'O', 'o', '1', 'l', 'I', 'i']) expect(PASSWORD_ALPHABET).not.toContain(ambiguous);
  });
});

describe('new passwords', () => {
  const ctx = { email: 'Marisol.Quint@example.com', temporary: 'Tz7qWm4kHp9rXc3v' };

  it("new passwords: under 12 characters, the temporary one, or containing the email's local part are refused", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(checkNewPassword('a'.repeat(11), ctx)).toBe('too_short');
    expect(checkNewPassword('', ctx)).toBe('too_short');
    expect(checkNewPassword('violet-harbor', ctx)).toBe('ok');
    expect(checkNewPassword('b'.repeat(12), ctx)).toBe('ok');
    expect(checkNewPassword(ctx.temporary, ctx)).toBe('same_as_temporary');
    // The local part in any case, anywhere in the password.
    expect(checkNewPassword('xxMARISOL.QUINTyy99', ctx)).toBe('contains_email');
    expect(checkNewPassword('marisol.quint-2026', ctx)).toBe('contains_email');
    // A local part under 4 characters is too common a string to refuse.
    expect(checkNewPassword('bob-likes-sailing', { email: 'bob@example.com', temporary: null })).toBe('ok');
    expect(checkNewPassword('abcd-likes-sailing', { email: 'abcd@example.com', temporary: null })).toBe('contains_email');
    // With no temporary password in play, any long enough one passes.
    expect(checkNewPassword(ctx.temporary, { ...ctx, temporary: null })).toBe('ok');
  });

  it('new passwords over 72 bytes are refused, since bcrypt would ignore the rest', () => {
    expect(PASSWORD_MAX_BYTES).toBe(72);
    expect(checkNewPassword('q'.repeat(73), ctx)).toBe('too_long');
    // 25 characters, but 75 bytes.
    expect(checkNewPassword('€'.repeat(25), ctx)).toBe('too_long');
    expect(checkNewPassword('q'.repeat(72), ctx)).toBe('ok');
    expect(checkNewPassword(`${'q'.repeat(69)}€`, ctx)).toBe('ok');
  });

  it('hashes with bcrypt at cost 12', async () => {
    const hash = await hashPassword('violet-harbor-lantern');
    expect(bcrypt.getRounds(hash)).toBe(12);
    expect(await bcrypt.compare('violet-harbor-lantern', hash)).toBe(true);
  });
});

describe('verifyStaffPassword', () => {
  const PW = 'violet-harbor-lantern';
  const fastHash = bcrypt.hashSync(PW, 4);

  it('matches the email in any case and reports must_change', async () => {
    tmp = tmpDb();
    const m = seedAgent(tmp.db, { email: 'tamsin.orr@example.com' });
    tmp.db.prepare('UPDATE agents SET password_hash = ?, password_must_change = 1 WHERE id = ?').run(fastHash, m.id);
    expect(await verifyStaffPassword(tmp.db, ' Tamsin.ORR@example.com ', PW)).toEqual({ ok: true, staffId: m.id, mustChange: true });
  });

  it('an unknown email, a wrong password and a member with no password all answer bad_credentials', async () => {
    tmp = tmpDb();
    const m = seedAgent(tmp.db, { email: 'tamsin.orr@example.com' });
    const none = seedAgent(tmp.db, { email: 'odo.brant@example.com' });
    tmp.db.prepare('UPDATE agents SET password_hash = ? WHERE id = ?').run(fastHash, m.id);
    const bad = { ok: false, reason: 'bad_credentials' };
    expect(await verifyStaffPassword(tmp.db, 'nobody.here@example.com', PW)).toEqual(bad);
    expect(await verifyStaffPassword(tmp.db, m.email!, 'not-the-password')).toEqual(bad);
    expect(await verifyStaffPassword(tmp.db, none.email!, PW)).toEqual(bad);
  });

  it('an inactive member answers inactive, even with the right password', async () => {
    tmp = tmpDb();
    const m = seedAgent(tmp.db, { email: 'tamsin.orr@example.com', active: false });
    tmp.db.prepare('UPDATE agents SET password_hash = ? WHERE id = ?').run(fastHash, m.id);
    expect(await verifyStaffPassword(tmp.db, m.email!, PW)).toEqual({ ok: false, reason: 'inactive' });
  });

  it('the third lockout in 24 hours voids the password, which then stays void', async () => {
    const base = Date.parse('2026-11-10T15:00:00.000Z');
    let at = base;
    setClockForTests(() => at);
    tmp = tmpDb();
    const m = seedAgent(tmp.db, { email: 'tamsin.orr@example.com' });
    const recent = [new Date(base - 3_600_000).toISOString(), new Date(base - 1_800_000).toISOString()];
    tmp.db
      .prepare('UPDATE agents SET password_hash = ?, password_failed_count = 4, password_lockouts = ? WHERE id = ?')
      .run(fastHash, JSON.stringify(recent), m.id);
    expect(await verifyStaffPassword(tmp.db, m.email!, 'wrong-wrong-wrong')).toEqual({ ok: false, reason: 'void' });
    at += 2 * 86_400_000;
    expect(await verifyStaffPassword(tmp.db, m.email!, PW)).toEqual({ ok: false, reason: 'void' });
    expect(tmp.db.prepare('SELECT password_hash FROM agents WHERE id = ?').pluck().get(m.id)).toBeNull();
  });

  it('a wrong password counts on top of failures another connection is still writing', async () => {
    tmp = tmpDb();
    const m = seedAgent(tmp.db, { email: 'tamsin.orr@example.com' });
    tmp.db.prepare('UPDATE agents SET password_hash = ? WHERE id = ?').run(fastHash, m.id);
    // Plain JavaScript on the server's own better-sqlite3: a second process on the same file. It takes the write lock,
    // raises the member's failures to 4, tells the test, holds the lock for 200 ms and commits.
    const worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const Database = require(workerData.driver);
       const db = new Database(workerData.file);
       db.pragma('busy_timeout = 5000');
       db.exec('BEGIN IMMEDIATE');
       db.prepare('UPDATE agents SET password_failed_count = 4 WHERE id = ?').run(workerData.id);
       parentPort.postMessage('holding');
       setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);`,
      { eval: true, workerData: { driver: createRequire(import.meta.url).resolve('better-sqlite3'), file: tmp.file, id: m.id } },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        worker.once('message', () => resolve());
        worker.once('error', reject);
      });
      // The fifth failure in a row: it waits for the other write, counts on top of it, and locks.
      expect(await verifyStaffPassword(tmp.db, m.email!, 'not-the-password')).toMatchObject({ ok: false, reason: 'locked' });
      const row = tmp.db.prepare('SELECT password_failed_count, password_locked_until FROM agents WHERE id = ?').get(m.id) as {
        password_failed_count: number;
        password_locked_until: string | null;
      };
      expect(row.password_locked_until).not.toBeNull();
      expect(row.password_failed_count).toBe(0);
    } finally {
      await worker.terminate();
    }
  });

  it('lockouts older than 24 hours do not count toward a void', async () => {
    const base = Date.parse('2026-11-10T15:00:00.000Z');
    setClockForTests(() => base);
    tmp = tmpDb();
    const m = seedAgent(tmp.db, { email: 'tamsin.orr@example.com' });
    const old = [new Date(base - 25 * 3_600_000).toISOString(), new Date(base - 1_800_000).toISOString()];
    tmp.db
      .prepare('UPDATE agents SET password_hash = ?, password_failed_count = 4, password_lockouts = ? WHERE id = ?')
      .run(fastHash, JSON.stringify(old), m.id);
    expect(await verifyStaffPassword(tmp.db, m.email!, 'wrong-wrong-wrong')).toEqual({
      ok: false,
      reason: 'locked',
      until: new Date(base + 15 * 60_000).toISOString(),
    });
  });
});
