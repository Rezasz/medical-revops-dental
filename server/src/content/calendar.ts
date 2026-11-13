// The content calendar (FD-76, spec §6.9 Content > Calendar): a Monday-to-Sunday week in the practice's zone of the items
// scheduled in it (by `scheduled_for`) and published in it (by `published_at`), with the days the practice is closed and
// how many approved items still wait for a time. Pure reads over the library; nothing here moves an item.

import { PRACTICE_TIME_ZONE, type CalendarDay, type CalendarEntry, type ContentChannel, type ContentType } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate, type Weekday } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';

const MAX_ENTRIES = 200;
const DAYS_BACK: Readonly<Record<Weekday, number>> = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };

/** The Monday of the date's week. */
export function weekOf(date: LocalDate): LocalDate {
  return addDays(date, -DAYS_BACK[weekdayOf(date)]);
}

interface Row {
  id: number;
  type: ContentType;
  title: string;
  channels: string;
  status: 'scheduled' | 'published';
  at: string;
}

/**
 * The week of `week` (any date in it; null is `now`'s week): each day's entries by time, at most 200 in the week (the
 * earliest kept), the days closed all day (a holiday or a weekday without hours), and `ready_to_schedule`, every
 * approved item with no time, whatever week is shown.
 */
export function contentCalendar(db: Db, week: LocalDate | null, now: Date): { week: LocalDate; today: LocalDate; days: CalendarDay[]; ready_to_schedule: number } {
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const monday = weekOf(week ?? today);
  const from = zonedInstant(monday, '00:00', PRACTICE_TIME_ZONE).toISOString();
  const to = zonedInstant(addDays(monday, 7), '00:00', PRACTICE_TIME_ZONE).toISOString();
  const rows = db
    .prepare(
      `SELECT id, type, title, channels, status, scheduled_for AS at FROM content_items WHERE status = 'scheduled' AND scheduled_for >= ? AND scheduled_for < ?
       UNION ALL
       SELECT id, type, title, channels, status, published_at AS at FROM content_items WHERE status = 'published' AND published_at >= ? AND published_at < ?
       ORDER BY at, id LIMIT ?`,
    )
    .all(from, to, from, to, MAX_ENTRIES) as Row[];
  const profile = getPracticeProfile(db);
  const days: CalendarDay[] = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(monday, i);
    return { date, closed: profile.holidays.includes(date) || profile.hours[weekdayOf(date)] === null, entries: [] };
  });
  for (const r of rows) {
    const entry: CalendarEntry = { id: r.id, type: r.type, title: r.title, channels: parseJson<ContentChannel[]>(r.channels, []), status: r.status, at: r.at };
    days.find((d) => d.date === localParts(new Date(r.at), PRACTICE_TIME_ZONE).date)?.entries.push(entry);
  }
  const ready = db.prepare("SELECT COUNT(*) FROM content_items WHERE status = 'approved' AND scheduled_for IS NULL").pluck().get() as number;
  return { week: monday, today, days, ready_to_schedule: ready };
}
