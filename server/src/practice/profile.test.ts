import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PracticeProfile } from '../contracts.js';
import { getSettings } from '../db/index.js';
import { captureLogger, tmpDb, type TmpDb } from '../../test/helpers.js';
import { DEFAULT_PRACTICE_PROFILE, getPracticeProfile, savePracticeProfile } from './profile.js';

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

const stored = () => t.db.prepare("SELECT value FROM settings WHERE key = 'practice_profile'").get();

describe('practice profile', () => {
  it('defaults to Atlantic Dental, Mon–Fri 07:30–16:30', () => {
    const p = getPracticeProfile(t.db);
    expect(p).toEqual(DEFAULT_PRACTICE_PROFILE);
    expect(p.name).toBe('Atlantic Dental');
    for (const d of ['mon', 'tue', 'wed', 'thu', 'fri'] as const) expect(p.hours[d]).toEqual({ open: '07:30', close: '16:30' });
    expect(p.hours.sat).toBeNull();
    expect(p.hours.sun).toBeNull();
    expect(p.holidays).toEqual([]);
    expect(p.phone).toBe('+16025550100');
    expect(p.email).toBe('frontdesk@example.com');
    expect(p.website).toBeNull();
    expect(p.address).toEqual({ line1: '100 N Example Ave', city: 'Phoenix', state: 'AZ', zip: '85004' });
  });

  it('saves and reloads a profile', () => {
    const next: PracticeProfile = {
      ...DEFAULT_PRACTICE_PROFILE,
      name: 'Test Family Dental',
      website: 'https://dental.example.com',
      hours: { ...DEFAULT_PRACTICE_PROFILE.hours, sat: { open: '08:00', close: '12:00' }, fri: null },
      holidays: ['2026-11-26', '2026-12-25'],
    };
    savePracticeProfile(t.db, next);
    expect(getPracticeProfile(t.db)).toEqual(next);
  });

  it('rejects a closing time before opening and a malformed holiday, saving nothing', () => {
    const backwards = { ...DEFAULT_PRACTICE_PROFILE, hours: { ...DEFAULT_PRACTICE_PROFILE.hours, tue: { open: '16:30', close: '07:30' } } };
    expect(() => savePracticeProfile(t.db, backwards)).toThrow();
    expect(() => savePracticeProfile(t.db, { ...DEFAULT_PRACTICE_PROFILE, holidays: ['26/11/2026'] })).toThrow();
    expect(() => savePracticeProfile(t.db, { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-02-30'] })).toThrow();
    expect(() => savePracticeProfile(t.db, { ...DEFAULT_PRACTICE_PROFILE, phone: 'call me' })).toThrow();
    expect(stored()).toBeUndefined();
    expect(getPracticeProfile(t.db)).toEqual(DEFAULT_PRACTICE_PROFILE);
  });

  it('an invalid save leaves the earlier profile in place', () => {
    const good = { ...DEFAULT_PRACTICE_PROFILE, name: 'Kept Dental' };
    savePracticeProfile(t.db, good);
    expect(() => savePracticeProfile(t.db, { ...good, name: '' })).toThrow();
    expect(getPracticeProfile(t.db).name).toBe('Kept Dental');
  });

  it('is not part of the settings API shape', () => {
    savePracticeProfile(t.db, DEFAULT_PRACTICE_PROFILE);
    expect(Object.keys(getSettings(t.db))).not.toContain('practice_profile');
  });

  it('does not hand out the shared default: a caller changing it leaks nowhere', () => {
    const first = getPracticeProfile(t.db);
    expect(first).not.toBe(DEFAULT_PRACTICE_PROFILE);
    first.holidays.push('2026-12-25');
    first.hours.mon!.open = '00:00';
    first.address.city = 'Elsewhere';
    first.name = 'Changed';
    const again = getPracticeProfile(t.db);
    expect(again.holidays).toEqual([]);
    expect(again.hours.mon).toEqual({ open: '07:30', close: '16:30' });
    expect(again.address.city).toBe('Phoenix');
    expect(again.name).toBe('Atlantic Dental');
    expect(DEFAULT_PRACTICE_PROFILE.holidays).toEqual([]);
    expect(DEFAULT_PRACTICE_PROFILE.hours.mon).toEqual({ open: '07:30', close: '16:30' });
  });

  it.each([
    ['https://dental.example.com'],
    ['http://dental.example.com/contact'],
    [null],
  ])('accepts the website %s', (website) => {
    savePracticeProfile(t.db, { ...DEFAULT_PRACTICE_PROFILE, website });
    expect(getPracticeProfile(t.db).website).toBe(website);
  });

  it.each([['javascript:alert(1)'], ['data:text/html,hi'], ['ftp://files.example.com'], ['file:///etc/passwd'], ['dental.example.com'], ['']])(
    'rejects the website %s and saves nothing',
    (website) => {
      expect(() => savePracticeProfile(t.db, { ...DEFAULT_PRACTICE_PROFILE, website })).toThrow();
      expect(stored()).toBeUndefined();
    },
  );

  describe('a stored profile that no longer validates', () => {
    const put = (value: string) =>
      t.db.prepare("INSERT INTO settings (key, value) VALUES ('practice_profile', ?)").run(value);

    it('falls back to the default and warns with the error class only', () => {
      const cap = captureLogger();
      put(JSON.stringify({ ...DEFAULT_PRACTICE_PROFILE, name: 'Private Patient Name', hours: { ...DEFAULT_PRACTICE_PROFILE.hours, mon: { open: '17:00', close: '08:00' } } }));
      expect(getPracticeProfile(t.db, cap.log)).toEqual(DEFAULT_PRACTICE_PROFILE);
      const warnings = cap.lines().filter((l) => l.level === 40);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ err: 'ZodError', msg: 'practice profile is invalid, using the default' });
      expect(cap.text()).not.toContain('Private Patient Name');
      expect(cap.text()).not.toContain('17:00');
    });

    it('does the same for text that is not JSON', () => {
      const cap = captureLogger();
      put('{not json');
      expect(getPracticeProfile(t.db, cap.log)).toEqual(DEFAULT_PRACTICE_PROFILE);
      expect(cap.lines().filter((l) => l.level === 40)).toEqual([expect.objectContaining({ err: 'SyntaxError' })]);
    });

    it('warns nothing for a valid or an unset profile', () => {
      const cap = captureLogger();
      getPracticeProfile(t.db, cap.log);
      savePracticeProfile(t.db, DEFAULT_PRACTICE_PROFILE);
      getPracticeProfile(t.db, cap.log);
      expect(cap.lines()).toEqual([]);
    });
  });
});
