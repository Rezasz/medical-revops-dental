import { PRACTICE_TIME_ZONE, type AppointmentTypeRule, type PracticeProfile, type SchedulingRules, type Slot, type SlotRequest } from '../contracts.js';
import type { AppointmentType, FreeInterval, Provider } from '../integrations/contracts/pms.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate } from '../lib/time.js';

// The slot finder (spec §6.7): pure. Dentrix reports free time inside its blocks; this decides which of it a visit
// type may use, and which at most `max_offers` times are worth saying out loud. Everything is read on the practice's
// wall clock, in PRACTICE_TIME_ZONE.

export interface SlotContext {
  rules: SchedulingRules;
  profile: PracticeProfile;
  providers: Provider[];
  /** an instant: the practice's clock (lib/clock.ts) */
  now: Date;
}

/**
 * Whether a reserve block's time has been let go (spec §6.7): its own date is today on the practice's clock and the
 * local time is at or after its `hold_until`. Before that, on any other date, and for a reserve with no release time,
 * it is held. Emergencies use a reserve either way; this decides only whether other types may.
 */
export function reserveReleased(interval: Pick<FreeInterval, 'date' | 'hold_until'>, now: Date): boolean {
  if (interval.hold_until === null) return false;
  const { date, time } = localParts(now, PRACTICE_TIME_ZONE);
  return interval.date === date && time >= interval.hold_until;
}

const MINUTE_MS = 60_000;
// A profile closed for a year is a practice that never opens; more is an error, not a loop.
const SEARCH_DAYS = 400;

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Doctor time an emergency may take when the reserve has none left (spec §6.7); hygiene only if its rule lists it. */
const OTHER_DOCTOR_TIME: readonly FreeInterval['block_kind'][] = ['major_production', 'restorative'];

interface Candidate {
  slot: Slot;
  startMinute: number;
  /** emergencies: index of the day in the search order, then 0 for the reserve and 1 for other doctor time */
  day: number;
  tier: number;
}

function isOpenDay(date: LocalDate, profile: PracticeProfile): boolean {
  return !profile.holidays.includes(date) && profile.hours[weekdayOf(date)] !== null;
}

/** Today, then the next day the practice is open: the only days an emergency is searched. */
export function emergencyDays(today: LocalDate, profile: PracticeProfile): LocalDate[] {
  for (let i = 1; i <= SEARCH_DAYS; i += 1) {
    const date = addDays(today, i);
    if (isOpenDay(date, profile)) return [today, date];
  }
  return [today];
}

function matchesProvider(rule: AppointmentTypeRule, providerId: string, kinds: ReadonlyMap<string, Provider['kind']>): boolean {
  if ('id' in rule.provider) return providerId === rule.provider.id;
  return kinds.get(providerId) === rule.provider.kind;
}

/**
 * Which tier of the type's own time an interval is, or null when the type may not use it. A reserve is kept for
 * emergencies until `reserveReleased`: after that any type may use it; before that, and on any later day, only an
 * emergency.
 */
function tierOf(interval: FreeInterval, rule: AppointmentTypeRule, emergency: boolean, now: Date): number | null {
  const kind = interval.block_kind;
  if (kind === 'lunch') return null;
  if (emergency) {
    if (kind === 'emergency_reserve') return 0;
    return OTHER_DOCTOR_TIME.includes(kind) || rule.blocks.some((b) => b === kind) ? 1 : null;
  }
  if (kind === 'emergency_reserve') return reserveReleased(interval, now) ? 0 : null;
  return rule.blocks.some((b) => b === kind) ? 0 : null;
}

function candidatesOf(free: readonly FreeInterval[], req: SlotRequest, ctx: SlotContext, rule: AppointmentTypeRule): Candidate[] {
  const { rules, profile, providers, now } = ctx;
  const emergency = req.type === 'emergency';
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const searchDays = emergency ? emergencyDays(today, profile) : null;
  const kinds = new Map(providers.map((p) => [p.id, p.kind]));
  const earliest = now.getTime() + rule.min_notice_minutes * MINUTE_MS;
  const declined = new Set((req.exclude ?? []).map((e) => `${e.date} ${e.start}`));
  const stated = req.prefer?.days?.length || req.prefer?.from || req.prefer?.to;
  const step = rules.step_minutes;

  const out: Candidate[] = [];
  for (const f of free) {
    if (f.date < req.from || f.date > req.to) continue;
    const day = searchDays ? searchDays.indexOf(f.date) : 0;
    if (day < 0) continue;
    if (req.provider_id !== undefined && f.provider_id !== req.provider_id) continue;
    if (!matchesProvider(rule, f.provider_id, kinds)) continue;
    const tier = tierOf(f, rule, emergency, now);
    if (tier === null) continue;
    const weekday = weekdayOf(f.date);
    const hours = profile.hours[weekday];
    if (!hours || profile.holidays.includes(f.date)) continue;
    const open = toMinutes(hours.open);
    const close = toMinutes(hours.close);
    const from = Math.max(toMinutes(f.start), open);
    const to = Math.min(toMinutes(f.end), close);
    for (let start = Math.ceil(from / step) * step; start + rule.minutes <= to; start += step) {
      const startTime = toTime(start);
      if (declined.has(`${f.date} ${startTime}`)) continue;
      if (zonedInstant(f.date, startTime, PRACTICE_TIME_ZONE).getTime() < earliest) continue;
      const endTime = toTime(start + rule.minutes);
      const prefer = req.prefer;
      const matches =
        Boolean(stated) &&
        (!prefer?.days?.length || prefer.days.includes(weekday)) &&
        (!prefer?.from || startTime >= prefer.from) &&
        (!prefer?.to || endTime <= prefer.to);
      out.push({
        slot: {
          date: f.date,
          start: startTime,
          end: endTime,
          provider_id: f.provider_id,
          operatory_id: f.operatory_id,
          block_id: f.block_id,
          block_kind: f.block_kind,
          matches_preference: matches,
        },
        startMinute: start,
        day,
        tier,
      });
    }
  }
  return out;
}

const compare = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);
const byTime = (a: Candidate, b: Candidate): number =>
  compare(a.slot.date, b.slot.date) || compare(a.slot.start, b.slot.start) || compare(a.slot.provider_id, b.slot.provider_id) || compare(a.slot.block_id, b.slot.block_id);

/**
 * At most `max_offers` slots for a visit type, best first.
 *
 * A candidate lies wholly inside one free interval of a provider the type uses, in a block the type may use (see
 * tierOf), on a step boundary, inside the opening hours of a day that is not a holiday, at least the type's notice
 * after `now`, and not among the declined times. Emergencies search today, then the next open day; on each the reserve
 * first, then other doctor time; nothing found is `[]` (the caller waitlists and hands off). Other types rank
 * preference matches first, then, for a type that is not a production type, time outside `major_production` before
 * time inside it, then the earliest. Offers are taken in that order, skipping one that starts within `spread_minutes`
 * of one already taken for the same provider and day. `matches_preference` is true only when a preference was stated
 * and every stated part of it holds.
 */
export function findSlots(free: readonly FreeInterval[], req: SlotRequest, ctx: SlotContext): Slot[] {
  const rule = ctx.rules.types.find((r) => r.type === req.type);
  if (!rule || req.from > req.to) return [];
  const ranked = candidatesOf(free, req, ctx, rule);
  if (req.type === 'emergency') {
    ranked.sort((a, b) => a.day - b.day || a.tier - b.tier || byTime(a, b));
  } else {
    const keepsProduction = !rule.production;
    const penalty = (c: Candidate): number => (keepsProduction && c.slot.block_kind === 'major_production' ? 1 : 0);
    ranked.sort((a, b) => Number(b.slot.matches_preference) - Number(a.slot.matches_preference) || penalty(a) - penalty(b) || byTime(a, b));
  }

  const taken: Candidate[] = [];
  for (const c of ranked) {
    if (taken.length >= ctx.rules.max_offers) break;
    const crowded = taken.some(
      (t) => t.slot.provider_id === c.slot.provider_id && t.slot.date === c.slot.date && Math.abs(t.startMinute - c.startMinute) < ctx.rules.spread_minutes,
    );
    if (!crowded) taken.push(c);
  }
  return taken.map((c) => c.slot);
}

/**
 * Whether `findSlots` could offer this exact slot for the type (FD-29 re-checks a signed slot with it before booking):
 * the same candidates, from the same free time, rules, hours, notice and reserve holds, with rank, spread and
 * `max_offers` out of the way. Date, start, end, provider, room and block must all be one candidate's.
 */
export function isSlotAllowed(
  free: readonly FreeInterval[],
  slot: Pick<Slot, 'date' | 'start' | 'end' | 'provider_id' | 'operatory_id' | 'block_id'>,
  type: AppointmentType,
  ctx: SlotContext,
): boolean {
  const rule = ctx.rules.types.find((r) => r.type === type);
  if (!rule) return false;
  const req: SlotRequest = { type, from: slot.date, to: slot.date, provider_id: slot.provider_id };
  return candidatesOf(free, req, ctx, rule).some(
    (c) =>
      c.slot.date === slot.date &&
      c.slot.start === slot.start &&
      c.slot.end === slot.end &&
      c.slot.provider_id === slot.provider_id &&
      c.slot.operatory_id === slot.operatory_id &&
      c.slot.block_id === slot.block_id,
  );
}
