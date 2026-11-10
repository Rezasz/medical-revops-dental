import { PRACTICE_TIME_ZONE } from '../contracts.js';
import type { BlockKind, FreeInterval } from '../integrations/contracts/pms.js';
import { localParts, weekdayOf, type LocalDate, type LocalTime } from '../lib/time.js';
import { reserveReleased, type SlotContext } from './slots.js';

// Open chair time (Today, FD-35; the huddle, FD-51): the same reading of Dentrix's free time as the slot finder, in
// minutes per provider rather than offers. Pure.

export interface OpenTime {
  provider_id: string;
  minutes: number;
  intervals: { start: LocalTime; end: LocalTime; block_kind: BlockKind }[];
}

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * The free minutes per provider on a date: inside the opening hours, without lunch, without time already past (today's
 * starts at the next `step_minutes` boundary) and without reserve time still held (see `reserveReleased`). Released
 * reserve time counts. A closed day, a holiday and a past day have none, and a provider with nothing open is left
 * out. Providers in id order, intervals in time order.
 */
export function openChairTime(free: readonly FreeInterval[], date: LocalDate, ctx: Omit<SlotContext, 'providers'>): OpenTime[] {
  const { date: today, time: nowTime } = localParts(ctx.now, PRACTICE_TIME_ZONE);
  const hours = ctx.profile.hours[weekdayOf(date)];
  if (date < today || !hours || ctx.profile.holidays.includes(date)) return [];
  const open = toMinutes(hours.open);
  const close = toMinutes(hours.close);
  // Nothing before now counts: the chair time that has passed cannot be filled. Today's time starts on the next step
  // boundary, so a gap keeps the same start as the minutes pass (a fill is keyed on it) and starts where an offer can.
  const step = ctx.rules.step_minutes;
  const floor = date === today ? Math.max(open, Math.ceil(toMinutes(nowTime) / step) * step) : open;

  const byProvider = new Map<string, OpenTime>();
  for (const f of free) {
    if (f.date !== date || f.block_kind === 'lunch') continue;
    if (f.block_kind === 'emergency_reserve' && !reserveReleased(f, ctx.now)) continue;
    const start = Math.max(toMinutes(f.start), floor);
    const end = Math.min(toMinutes(f.end), close);
    if (end <= start) continue;
    const entry = byProvider.get(f.provider_id) ?? { provider_id: f.provider_id, minutes: 0, intervals: [] };
    entry.minutes += end - start;
    entry.intervals.push({ start: toTime(start), end: toTime(end), block_kind: f.block_kind });
    byProvider.set(f.provider_id, entry);
  }
  const out = [...byProvider.values()].sort((a, b) => (a.provider_id < b.provider_id ? -1 : a.provider_id > b.provider_id ? 1 : 0));
  for (const o of out) o.intervals.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return out;
}
