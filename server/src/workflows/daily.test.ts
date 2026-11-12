import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, tmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { claimDaily, releaseDaily } from './daily.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
let restore: (() => void) | undefined;
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  restore?.();
  restore = undefined;
});

describe('releaseDaily', () => {
  it('gives that key back its claim for that day, and touches no other day or key', () => {
    restore = freezeClock('2026-11-10T13:59:00.000Z');
    const tmp = tmpDb();
    cleanup = tmp.cleanup;
    const profile = getPracticeProfile(tmp.db);
    const claim = (key: string, date: string): boolean => claimDaily(tmp.db, key, '07:00', phx(date, '07:00'), profile);

    expect(claim('rep:a', '2026-11-10')).toBe(true);
    expect(claim('rep:b', '2026-11-10')).toBe(true);
    expect(claim('rep:a', '2026-11-10')).toBe(false);

    // Another day's release leaves today's claim standing (a row holds the last day only).
    releaseDaily(tmp.db, 'rep:a', '2026-11-09');
    expect(claim('rep:a', '2026-11-10')).toBe(false);
    // Another key's release leaves this key's claim standing.
    releaseDaily(tmp.db, 'rep:other', '2026-11-10');
    expect(claim('rep:a', '2026-11-10')).toBe(false);

    releaseDaily(tmp.db, 'rep:a', '2026-11-10');
    expect(claim('rep:a', '2026-11-10')).toBe(true);
    // The other key kept its own claim through it all.
    expect(claim('rep:b', '2026-11-10')).toBe(false);
    // A released day never un-claims a later one: a claim on the 11th is not undone by releasing the 10th.
    expect(claim('rep:a', '2026-11-11')).toBe(true);
    releaseDaily(tmp.db, 'rep:a', '2026-11-10');
    expect(claim('rep:a', '2026-11-11')).toBe(false);
  });
});
