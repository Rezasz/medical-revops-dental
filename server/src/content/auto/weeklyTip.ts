// "Every Monday at 8:00 AM → oral-health tip" (FD-76, spec §6.9): the week's tip, from the 52 fixed texts, as a social
// post on Instagram and Facebook. No model, no price, no promise, no advice to one person. A week is a source when the
// automation was on at or before its Monday 08:00 (practice time), and it comes due at the first tick at or after that
// time; Run now ignores the time of day only.

import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import type { Actor } from '../../exceptions/types.js';
import { addDays, localParts, zonedInstant, type LocalDate } from '../../lib/time.js';
import type { ContentAutomation } from '../automations.js';
import { weekOf } from '../calendar.js';
import { createItem } from '../store.js';
import { ORAL_HEALTH_TIPS } from '../tips.js';

const SYSTEM: Actor = { kind: 'system' };
const HASHTAGS = '#oralhealth #healthysmile #dentaltips';
const VISUAL = 'A bright, friendly graphic with the tip in large type and a smiling toothbrush, with no real person in it';

/** The ISO year and week number of the week that starts on `monday`: the week holding its Thursday. */
export function isoWeekOf(monday: LocalDate): { year: number; week: number } {
  const thursday = addDays(monday, 3);
  const year = Number(thursday.slice(0, 4));
  const days = (Date.parse(thursday) - Date.parse(`${year}-01-01`)) / 86_400_000;
  return { year, week: Math.floor(days / 7) + 1 };
}

export const weeklyTip: ContentAutomation = {
  key: 'weekly_tip',
  label: 'Weekly oral-health tip',
  trigger: 'Every Monday at 8:00 AM → oral-health tip',
  order: 30,
  async run(deps, ctx) {
    const monday = weekOf(localParts(ctx.now, PRACTICE_TIME_ZONE).date);
    const due = zonedInstant(monday, '08:00', PRACTICE_TIME_ZONE).getTime();
    // A week that began before the automation was switched on is older than on_since: never back-filled.
    if (Date.parse(ctx.on_since) > due) return ctx.made();
    if (!ctx.manual && ctx.now.getTime() < due) return ctx.made();
    const { year, week } = isoWeekOf(monday);
    const label = `${year}-W${String(week).padStart(2, '0')}`;
    const ref = `week:${label}`;
    if (ctx.claimed(ref)) return ctx.made();
    const tip = ORAL_HEALTH_TIPS[week % 52]!;
    const item = ctx.claim(ref, () =>
      createItem(
        deps.db,
        { type: 'social_post', title: tip.title, body: `${tip.body}\n\n${HASHTAGS}`, visual: VISUAL, channels: ['instagram', 'facebook'], tags: [], featured_patient_id: null, source: 'tip', source_ref: label, ai: false },
        SYSTEM,
      ),
    );
    if (item) await ctx.submit(item);
    return ctx.made();
  },
};
