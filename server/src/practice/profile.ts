import { z } from 'zod';
import type { PracticeProfile } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { Logger } from '../deps.js';
import { normalisePhone } from '../lib/phone.js';
import { addDays } from '../lib/time.js';

// Stored in the settings table under one key, outside AppSettings and the settings API (spec §6.4).
const KEY = 'practice_profile';

export const DEFAULT_PRACTICE_PROFILE: PracticeProfile = {
  name: 'Atlantic Dental',
  phone: '+16025550100',
  email: 'frontdesk@example.com',
  website: null,
  address: { line1: '100 N Example Ave', city: 'Phoenix', state: 'AZ', zip: '85004' },
  hours: {
    mon: { open: '07:30', close: '16:30' },
    tue: { open: '07:30', close: '16:30' },
    wed: { open: '07:30', close: '16:30' },
    thu: { open: '07:30', close: '16:30' },
    fri: { open: '07:30', close: '16:30' },
    sat: null,
    sun: null,
  },
  holidays: [],
};

const text = z.string().trim().min(1);
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');
// A real calendar date: 2026-02-30 shapes like a date and is not one.
const localDate = z
  .string()
  .refine((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && addDays(d, 0) === d, 'must be a real date, YYYY-MM-DD');
const hoursOrClosed = z
  .object({ open: localTime, close: localTime })
  .refine((h) => h.open < h.close, 'must close after it opens')
  .nullable();

const profileSchema = z.object({
  name: text,
  phone: z.string().refine((v) => normalisePhone(v) === v, 'must be E.164'),
  email: z.email(),
  // A link that staff and patients can click: a javascript: or data: URL must never be storable.
  website: z.url({ protocol: /^https?$/ }).nullable(),
  address: z.object({ line1: text, city: text, state: z.string().regex(/^[A-Z]{2}$/), zip: z.string().regex(/^\d{5}$/) }),
  hours: z.object({
    mon: hoursOrClosed,
    tue: hoursOrClosed,
    wed: hoursOrClosed,
    thu: hoursOrClosed,
    fri: hoursOrClosed,
    sat: hoursOrClosed,
    sun: hoursOrClosed,
  }),
  holidays: z.array(localDate),
});

/**
 * The saved profile, or a copy of the Atlantic Dental default when none is saved or the saved one no longer
 * validates (logged as a warning with the error class only: the profile carries contact details).
 * Always a fresh object, so a caller changing it cannot change the default or a later read.
 */
export function getPracticeProfile(db: Db, log?: Pick<Logger, 'warn'>): PracticeProfile {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return structuredClone(DEFAULT_PRACTICE_PROFILE);
  let errClass: string;
  try {
    const parsed = profileSchema.safeParse(JSON.parse(row.value));
    if (parsed.success) return parsed.data;
    errClass = parsed.error.name;
  } catch (err) {
    errClass = err instanceof Error ? err.name : 'error';
  }
  const message = 'practice profile is invalid, using the default';
  // No logger passed: stderr, so the fallback is never silent.
  if (log) log.warn({ err: errClass }, message);
  else console.warn(JSON.stringify({ level: 'warn', err: errClass, msg: message }));
  return structuredClone(DEFAULT_PRACTICE_PROFILE);
}

/** Validates, then saves. Throws on an invalid profile and saves nothing. */
export function savePracticeProfile(db: Db, p: PracticeProfile): void {
  const valid = profileSchema.parse(p);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    KEY,
    JSON.stringify(valid),
  );
}
