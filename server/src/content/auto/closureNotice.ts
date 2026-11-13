// "7 days before a holiday or closure → notice" (FD-76, spec §6.9): the practice profile's holidays, consecutive dates
// together with any closed days between them in one group, one fixed-text notice a group, made when its first date is 7
// days away or less and still ahead. Only holiday dates count: the ordinary weekend never makes a notice. No model.

import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../../contracts.js';
import type { Actor } from '../../exceptions/types.js';
import { readablePhone } from '../../lib/phone.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate } from '../../lib/time.js';
import { nextOpenAt } from '../../practice/hours.js';
import type { ContentAutomation } from '../automations.js';
import { createItem } from '../store.js';

const SYSTEM: Actor = { kind: 'system' };
const DAY_MS = 86_400_000;
const NOTICE_DAYS = 7;
// A closed stretch longer than this between two holidays is two closures, not one.
const MAX_GAP_DAYS = 6;
const VISUAL = "A simple graphic of the practice's door with a closed sign and the dates, with no real person in it";

const closedAllDay = (date: LocalDate, p: PracticeProfile): boolean => p.holidays.includes(date) || p.hours[weekdayOf(date)] === null;
const daysBetween = (from: LocalDate, to: LocalDate): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** The holidays in runs: a holiday joins the run before it when every day between them is closed all day. */
export function closures(p: PracticeProfile): { first: LocalDate; last: LocalDate }[] {
  const out: { first: LocalDate; last: LocalDate }[] = [];
  for (const date of [...new Set(p.holidays)].sort()) {
    const cur = out[out.length - 1];
    const gap = cur ? daysBetween(cur.last, date) - 1 : 0;
    const bridged = cur !== undefined && gap <= MAX_GAP_DAYS && Array.from({ length: gap }, (_, i) => addDays(cur.last, i + 1)).every((d) => closedAllDay(d, p));
    if (cur && bridged) cur.last = date;
    else out.push({ first: date, last: date });
  }
  return out;
}

const dayLabel = (date: LocalDate): string => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** "7:30 AM" for a 24-hour "07:30". */
function clockLabel(time: string): string {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export const closureNotice: ContentAutomation = {
  key: 'closure_notice',
  label: 'Holiday and closure notices',
  trigger: '7 days before a holiday or closure → notice',
  order: 40,
  async run(deps, ctx) {
    const today = localParts(ctx.now, PRACTICE_TIME_ZONE).date;
    for (const group of closures(ctx.profile)) {
      const ahead = daysBetween(today, group.first);
      // Due inside the 7 days and still ahead: a closure that has begun makes none.
      if (ahead < 1 || ahead > NOTICE_DAYS) continue;
      // The source's time is the first date: nothing older than on_since (an upcoming closure never is).
      if (zonedInstant(group.first, '00:00', PRACTICE_TIME_ZONE).getTime() < Date.parse(ctx.on_since)) continue;
      const ref = `closure:${group.first}`;
      if (ctx.claimed(ref)) continue;
      const back = localParts(nextOpenAt(zonedInstant(addDays(group.last, 1), '00:00', PRACTICE_TIME_ZONE), ctx.profile), PRACTICE_TIME_ZONE);
      const range = group.last === group.first ? dayLabel(group.first) : `${dayLabel(group.first)} through ${dayLabel(group.last)}`;
      const body = `${ctx.profile.name} will be closed ${range}. We'll be back ${dayLabel(back.date)} at ${clockLabel(back.time)}. For a dental emergency, call ${readablePhone(ctx.profile.phone)} for instructions.`;
      const item = ctx.claim(ref, () =>
        createItem(
          deps.db,
          { type: 'social_post', title: `Closed ${range}`, body, visual: VISUAL, channels: ['facebook', 'instagram', 'google_business'], tags: [], featured_patient_id: null, source: 'closure', source_ref: group.first, ai: false },
          SYSTEM,
        ),
      );
      if (item) await ctx.submit(item);
    }
    return ctx.made();
  },
};
