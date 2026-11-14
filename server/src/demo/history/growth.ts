import { createRandom, deriveSeed, type Random } from '../../lib/random.js';
import { addDays, weekdayOf, type LocalDate } from '../../lib/time.js';
import { dayNumber, threadKey } from './plan.js';
import type { Lang } from './texts.js';
import type { HistoryAction, HistoryContext, HistoryPart } from './types.js';

// What the website and ads parts (FD-102) share: the replay of an FD-78 part, and the window-wide choice of the invented number
// each lead and form uses, worked out once per context in a WeakMap as `routesOf` is. Pure: every choice comes from `deriveSeed`
// over the seed and the context's own facts, so planning day 40 alone gives what planning days 1 to 40 would.

/**
 * One part's plan for one day, with the generator its seed, the day and its key give: the one way a part is planned. `run.ts`'s
 * `planPart` is this function (run.ts imports parts.ts, which imports the parts that replay, so the definition lives here and
 * run.ts takes it: importing the other way would close a cycle). A second copy of the seed expression could drift from `planDay`'s
 * and move every replayed episode id.
 */
export const replay = (ctx: HistoryContext, d: LocalDate, part: HistoryPart): HistoryAction[] => part.plan(ctx, d, createRandom(deriveSeed(ctx.seed, d, part.key)));

/** One of the items, by weight (weights of 0 or less are never picked); null when none has weight. */
export function pickWeighted<T>(rng: Random, items: readonly T[], weight: (item: T) => number): T | null {
  const total = items.reduce((sum, item) => sum + Math.max(0, weight(item)), 0);
  if (total <= 0) return null;
  let roll = rng.next() * total;
  for (const item of items) {
    roll -= Math.max(0, weight(item));
    if (roll < 0) return item;
  }
  return items.filter((item) => weight(item) > 0).at(-1) ?? null;
}

// ───────────── the people ─────────────

const FIRST_NAMES = [
  'Alder', 'Aspen', 'Birch', 'Briar', 'Cedar', 'Clover', 'Dahlia', 'Dune', 'Elm', 'Ember', 'Fern', 'Flint', 'Garnet', 'Glade', 'Heath', 'Hollis',
  'Indigo', 'Iris', 'Jasper', 'Juniper', 'Kestrel', 'Kit', 'Laurel', 'Linden', 'Marlow', 'Moss', 'Nettle', 'Nova', 'Onyx', 'Oriel', 'Pine', 'Piper',
] as const;
const LAST_NAMES = ['Ashby', 'Brook', 'Coleman', 'Dalton', 'Ellery', 'Fairfax', 'Garrity', 'Hadley', 'Ingram', 'Jarrett', 'Kellner', 'Lindqvist', 'Mercer', 'Norwood', 'Ostrander', 'Prescott'] as const;
/** The share of the invented people who write in Spanish. */
const SPANISH_SHARE = 0.2;

export interface Person {
  first: string;
  last: string;
  lang: Lang;
}

/**
 * The invented person a number belongs to. A number comes back after 14 days, and the same conversation then shows the same
 * person: every lead and form on it takes the name and language from here, drawn from the seed and the number alone.
 */
export function personOf(ctx: HistoryContext, number: string): Person {
  const rng = createRandom(deriveSeed(ctx.seed, 'person', number));
  return { first: rng.pick(FIRST_NAMES), last: rng.pick(LAST_NAMES), lang: rng.chance(SPANISH_SHARE) ? 'es' : 'en' };
}

// ───────────── the forms and the numbers ─────────────

/** Forms a day brings: 1 to 3 on a weekday, 0 or 1 on a weekend day. Drawn from its own generator, so any day alone gives it. */
export function formDemand(ctx: HistoryContext, day: LocalDate): number {
  if (!ctx.growth || ctx.growth.forms.length === 0) return 0;
  const rng = createRandom(deriveSeed(ctx.seed, 'forms', 'count', day));
  const w = weekdayOf(day);
  return w === 'sat' || w === 'sun' ? rng.int(0, 1) : rng.int(1, 3);
}

/** A number opens at most one thread of these parts in any this many days (the lead-not-booked audience reads 14). */
export const NUMBER_SPACING_DAYS = 14;

export interface NumberPlan {
  /** by practice day, the invented numbers the ad leads that do not book use, and those the forms use, in the order they are used */
  ads: Map<LocalDate, string[]>;
  forms: Map<LocalDate, string[]>;
  /** the leads and forms with no number free that day: dropped, and counted here */
  dropped: { ads: number; forms: number };
}

const numberPlans = new WeakMap<HistoryContext, NumberPlan>();

/**
 * The invented numbers of the window (ruling 8). An ad lead that does not book takes one from the index class
 * `(n + i) % 3 === 1`, a form from `=== 2` (the calls part keeps `=== 0` for voice), `n` being the day number and `i` the
 * number's place in `ctx.freeNumbers`. A number is used at most once in any 14 days, by either, the longest unused first.
 * `freshLeads` is the ads part's own demand (the leads that do not book, by day): ads.ts owns the lead plan, so it is handed in, and
 * the website and ads parts pass the same function (`freshLeadsOn`).
 */
export function numbersOf(ctx: HistoryContext, freshLeads: (day: LocalDate) => number): NumberPlan {
  const hit = numberPlans.get(ctx);
  if (hit) return hit;
  const plan: NumberPlan = { ads: new Map(), forms: new Map(), dropped: { ads: 0, forms: 0 } };
  numberPlans.set(ctx, plan);
  const last = new Map<string, number>();
  for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) {
    const n = dayNumber(d);
    const take = (cls: number, want: number): string[] => {
      const free = ctx.freeNumbers
        .map((num, i) => ({ num, i }))
        .filter(({ num, i }) => (n + i) % 3 === cls && !ctx.takenAddresses.has(threadKey('sms', num)) && n - (last.get(num) ?? -Infinity) >= NUMBER_SPACING_DAYS)
        .sort((a, b) => (last.get(a.num) ?? -Infinity) - (last.get(b.num) ?? -Infinity) || a.i - b.i)
        .slice(0, want)
        .map((f) => f.num);
      for (const num of free) last.set(num, n);
      return free;
    };
    const wantAds = freshLeads(d);
    const wantForms = formDemand(ctx, d);
    const ads = take(1, wantAds);
    const forms = take(2, wantForms);
    plan.ads.set(d, ads);
    plan.forms.set(d, forms);
    plan.dropped.ads += wantAds - ads.length;
    plan.dropped.forms += wantForms - forms.length;
  }
  return plan;
}
