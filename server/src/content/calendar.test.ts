// FD-76's calendar over a real database: the week in the practice zone, what shows on it, and what is ready to
// schedule. Names are invented. The clock is frozen on Monday 2026-11-09 at 10:00 in Phoenix (UTC-7, no daylight time).
import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { ContentChannel, ContentInput, ContentType } from '../contracts.js';
import { getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { contentCalendar, weekOf } from './calendar.js';
import { createItem } from './store.js';

const NOW = new Date('2026-11-09T17:00:00.000Z');
let tmp: TmpDb | null = null;
let restore: (() => void) | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
  restore?.();
  restore = null;
});

function rig() {
  restore = freezeClock('2026-11-09T17:00:00.000Z');
  tmp = tmpDb();
  const { db } = tmp;
  /** An item in `status` with its time set directly: the calendar reads rows, and the moves are FD-75's. */
  const item = (title: string, status: 'approved' | 'scheduled' | 'published' | 'drafting', at: string | null, over: { type?: ContentType; channels?: ContentChannel[] } = {}): number => {
    const input: ContentInput = { type: over.type ?? 'social_post', title, body: 'A bright smile starts with a check-up. #smile', visual: null, channels: over.channels ?? ['instagram'], tags: [], featured_patient_id: null };
    const made = createItem(db, { ...input, source: 'manual', source_ref: null, ai: false }, { kind: 'system' });
    const col = status === 'published' ? 'published_at' : 'scheduled_for';
    db.prepare(`UPDATE content_items SET status = ?, ${col} = ? WHERE id = ?`).run(status, at, made.id);
    return made.id;
  };
  return { db, item };
}

describe('the content calendar', () => {
  it('the week runs Monday to Sunday in the practice zone', () => {
    const r = rig();
    // 2026-11-15 is a Sunday: 23:30 in Phoenix is 06:30 UTC on the 16th, still this week. 00:00 on the 16th is the next.
    r.item('Sunday late', 'scheduled', '2026-11-16T06:30:00.000Z');
    r.item('Monday next week', 'scheduled', '2026-11-16T07:00:00.000Z');
    // 17:00 UTC on the 8th is 10:00 Sunday the 8th in Phoenix: last week. Monday 00:00 Phoenix is 07:00 UTC.
    r.item('Sunday before', 'scheduled', '2026-11-08T17:00:00.000Z');
    r.item('Monday first minute', 'scheduled', '2026-11-09T07:00:00.000Z');

    for (const day of ['2026-11-09', '2026-11-11', '2026-11-15']) expect(weekOf(day), day).toBe('2026-11-09');
    expect(weekOf('2026-11-16')).toBe('2026-11-16');
    // A month and a year boundary: Wednesday 2025-12-31 reads as Monday 2025-12-29; Sunday 2026-03-01 as Monday 2026-02-23.
    expect(weekOf('2025-12-31')).toBe('2025-12-29');
    expect(weekOf('2026-03-01')).toBe('2026-02-23');

    const cal = contentCalendar(r.db, '2026-11-12', NOW);
    expect(cal.week).toBe('2026-11-09');
    expect(cal.today).toBe('2026-11-09');
    expect(cal.days.map((d) => d.date)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
    const titles = cal.days.map((d) => d.entries.map((e) => e.title));
    expect(titles).toEqual([['Monday first minute'], [], [], [], [], [], ['Sunday late']]);
    // No week asked for: this week; a week asked for shows that one, with today where it falls.
    expect(contentCalendar(r.db, null, NOW).week).toBe('2026-11-09');
    const next = contentCalendar(r.db, '2026-11-16', NOW);
    expect([next.week, next.today, next.days[0]?.date, next.days[0]?.entries.map((e) => e.title)]).toEqual(['2026-11-16', '2026-11-09', '2026-11-16', ['Monday next week']]);
  });

  it('scheduled and published items both show; closed days are marked', () => {
    const r = rig();
    savePracticeProfile(r.db, { ...getPracticeProfile(r.db), holidays: ['2026-11-12'] });
    // Two on Tuesday given out of order, so the day's sort by time is what orders them; one published on Wednesday.
    r.item('Tuesday afternoon', 'scheduled', '2026-11-10T21:00:00.000Z', { channels: ['facebook', 'instagram'] });
    r.item('Tuesday morning', 'scheduled', '2026-11-10T16:00:00.000Z', { type: 'video_script', channels: ['youtube'] });
    const published = r.item('Wednesday published', 'published', '2026-11-11T18:00:00.000Z');
    // Neither a draft, an approved item without a time, nor an item scheduled outside the week shows.
    r.item('A draft', 'drafting', null);
    r.item('Approved, no time', 'approved', null);
    r.item('Scheduled far off', 'scheduled', '2026-12-20T18:00:00.000Z');

    const cal = contentCalendar(r.db, '2026-11-09', NOW);
    expect(cal.days[1]?.entries).toEqual([
      { id: expect.any(Number), type: 'video_script', title: 'Tuesday morning', channels: ['youtube'], status: 'scheduled', at: '2026-11-10T16:00:00.000Z' },
      { id: expect.any(Number), type: 'social_post', title: 'Tuesday afternoon', channels: ['facebook', 'instagram'], status: 'scheduled', at: '2026-11-10T21:00:00.000Z' },
    ]);
    expect(cal.days[2]?.entries).toEqual([{ id: published, type: 'social_post', title: 'Wednesday published', channels: ['instagram'], status: 'published', at: '2026-11-11T18:00:00.000Z' }]);
    expect(cal.days.flatMap((d) => d.entries)).toHaveLength(3);
    // Closed: the holiday (Thursday) and the two weekend days; the open weekdays are not.
    expect(cal.days.map((d) => d.closed)).toEqual([false, false, false, true, false, true, true]);
  });

  it('ready_to_schedule counts approved items with no time', () => {
    const r = rig();
    r.item('Ready one', 'approved', null);
    r.item('Ready two', 'approved', null);
    r.item('Scheduled', 'scheduled', '2026-11-10T16:00:00.000Z');
    r.item('Drafting', 'drafting', null);
    r.item('Published', 'published', '2026-11-10T16:00:00.000Z');
    expect(contentCalendar(r.db, null, NOW).ready_to_schedule).toBe(2);
    // It counts every approved item, whatever week is shown.
    expect(contentCalendar(r.db, '2027-01-04', NOW).ready_to_schedule).toBe(2);
  });

  it('at most 200 entries in the week', () => {
    const r = rig();
    for (let n = 0; n < 205; n++) r.item(`Post ${n}`, 'scheduled', new Date(Date.parse('2026-11-10T16:00:00.000Z') + n * 60_000).toISOString());
    const cal = contentCalendar(r.db, null, NOW);
    const all = cal.days.flatMap((d) => d.entries);
    expect(all).toHaveLength(200);
    // The earliest 200 by time are kept.
    expect(all[0]?.title).toBe('Post 0');
    expect(all[199]?.title).toBe('Post 199');
  });
});
