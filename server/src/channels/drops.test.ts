import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { countDrop, listDrops } from './drops.js';

let t: TmpDb | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
});

describe('inbound drops', () => {
  it('drops count per day, channel and reason', () => {
    t = tmpDb();
    const { db } = t;
    expect(listDrops(db, '2026-11-01')).toEqual([]);
    countDrop(db, 'whatsapp', 'not_allowlisted', '2026-11-09');
    countDrop(db, 'whatsapp', 'not_allowlisted', '2026-11-10');
    countDrop(db, 'whatsapp', 'not_allowlisted', '2026-11-10');
    countDrop(db, 'sms', 'not_allowlisted', '2026-11-10');
    countDrop(db, 'whatsapp', 'not_allowlisted', '2026-10-20');

    expect(listDrops(db, '2026-11-01')).toEqual([
      { day: '2026-11-09', channel: 'whatsapp', reason: 'not_allowlisted', count: 1 },
      { day: '2026-11-10', channel: 'sms', reason: 'not_allowlisted', count: 1 },
      { day: '2026-11-10', channel: 'whatsapp', reason: 'not_allowlisted', count: 2 },
    ]);
    // The day the list starts on is in it; an earlier one is not.
    expect(listDrops(db, '2026-11-10').map((d) => [d.day, d.channel, d.count])).toEqual([
      ['2026-11-10', 'sms', 1],
      ['2026-11-10', 'whatsapp', 2],
    ]);
    expect(db.prepare('SELECT COUNT(*) FROM inbound_drops').pluck().get()).toBe(4);
  });
});
