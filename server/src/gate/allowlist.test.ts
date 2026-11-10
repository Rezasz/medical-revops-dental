import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { setClockForTests } from '../lib/clock.js';
import { addToDemoAllowlist, isDemoAllowlisted, listDemoAllowlist, removeFromDemoAllowlist } from './allowlist.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

describe('the demo allowlist', () => {
  it('holds E.164 numbers, each once, and answers only for an exact number', () => {
    tmp = tmpDb();
    const { db } = tmp;
    setClockForTests(() => Date.parse('2026-11-10T17:00:00Z'));
    const admin = seedAgent(db, { role: 'admin' });
    expect(isDemoAllowlisted(db, '+16025550142')).toBe(false);
    expect(addToDemoAllowlist(db, { phone: '+16025550142', label: 'Demo phone' }, admin.id)).toBe('added');
    expect(addToDemoAllowlist(db, { phone: '+16025550142', label: 'Again' }, null)).toBe('exists');
    expect(addToDemoAllowlist(db, { phone: '+14805550143', label: 'Owner phone' }, null)).toBe('added');
    expect(isDemoAllowlisted(db, '+16025550142')).toBe(true);
    // Only the exact E.164 form: the gate and FD-22 always pass a normalised number.
    expect(isDemoAllowlisted(db, '6025550142')).toBe(false);
    expect(isDemoAllowlisted(db, '+16025550199')).toBe(false);
    expect(listDemoAllowlist(db)).toEqual([
      { phone: '+14805550143', label: 'Owner phone', added_at: '2026-11-10T17:00:00.000Z' },
      { phone: '+16025550142', label: 'Demo phone', added_at: '2026-11-10T17:00:00.000Z' },
    ]);
    expect(db.prepare('SELECT added_by FROM demo_allowlist WHERE phone = ?').pluck().get('+16025550142')).toBe(admin.id);

    expect(removeFromDemoAllowlist(db, '+16025550142')).toBe(true);
    expect(removeFromDemoAllowlist(db, '+16025550142')).toBe(false);
    expect(isDemoAllowlisted(db, '+16025550142')).toBe(false);
  });
});
