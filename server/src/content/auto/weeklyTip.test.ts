// FD-76's weekly tip over a real database: no model, fixed copy, one a week from Monday 08:00 practice time. Names are
// invented. Phoenix is UTC-7 all year, so Monday 08:00 is 15:00Z.
import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, type TestDeps, type TmpDb } from '../../../test/helpers.js';
import type { Db } from '../../db/core.js';
import { setClockForTests } from '../../lib/clock.js';
import { runAutomations, switchAutomation } from '../automations.js';
import { getItem } from '../store.js';

let made: { deps: TestDeps; tmp: TmpDb } | null = null;
afterEach(async () => {
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = null;
  setClockForTests(null);
});

/** ISO weeks 46 and 47 of 2026 begin on Monday the 9th and the 16th; the tips are the 47th and 48th of the list (index 46, 47). */
function rig(startIso: string) {
  let clockMs = Date.parse(startIso);
  setClockForTests(() => clockMs);
  made = makeDeps();
  const { deps } = made;
  const signal = new AbortController().signal;
  return {
    deps,
    db: deps.db,
    at: (iso: string) => void (clockMs = Date.parse(iso)),
    run: (only?: string) => runAutomations(deps, new Date(clockMs), signal, only),
    tips: (db: Db = deps.db) => db.prepare("SELECT id FROM content_items WHERE source = 'tip' ORDER BY id").pluck().all() as number[],
  };
}

describe('the weekly tip', () => {
  it('one tip a week, at or after Monday 08:00', async () => {
    const r = rig('2026-11-08T19:00:00.000Z'); // Sunday 12:00 in Phoenix
    switchAutomation(r.db, 'weekly_tip', true, { kind: 'system' });

    // 07:59 Monday: not yet.
    r.at('2026-11-09T14:59:00.000Z');
    expect(await r.run()).toEqual({ weekly_tip: 0 });
    expect(r.tips()).toEqual([]);

    // 08:00 Monday: this week's tip, the 47th of the 52 (ISO week 46, index 46), with the fixed copy and no model.
    r.at('2026-11-09T15:00:00.000Z');
    expect(await r.run()).toEqual({ weekly_tip: 1 });
    const [id] = r.tips();
    const item = getItem(r.db, id!)!;
    expect(item).toMatchObject({
      type: 'social_post',
      title: 'Use your dental benefits',
      channels: ['instagram', 'facebook'],
      source: 'tip',
      source_ref: '2026-W46',
      source_label: 'Weekly tip',
      ai: false,
      status: 'in_review',
      featured: null,
      hits: [],
    });
    expect(item.approval_id).toBeNull(); // this install has no Content workflow; the item is in review on Content
    expect(item.body).toMatch(/^Many dental plans reset at the end of the year\./);
    expect(item.body).toMatch(/\n\n#oralhealth #healthysmile #dentaltips$/);
    expect(r.deps.chatModel).toMatchObject({ requests: [] });

    // Later that day and the days after: the week's tip is made once.
    for (const later of ['2026-11-09T15:05:00.000Z', '2026-11-09T22:00:00.000Z', '2026-11-12T17:00:00.000Z', '2026-11-15T20:00:00.000Z']) {
      r.at(later);
      expect(await r.run(), later).toEqual({ weekly_tip: 0 });
    }
    expect(r.tips()).toHaveLength(1);

    // Next Monday 08:00: the next week's tip, the next in the list.
    r.at('2026-11-16T15:00:00.000Z');
    expect(await r.run()).toEqual({ weekly_tip: 1 });
    expect(r.tips()).toHaveLength(2);
    expect(getItem(r.db, r.tips()[1]!)).toMatchObject({ title: 'Holiday sweets and sticky treats', source_ref: '2026-W47' });
    expect(r.db.prepare("SELECT source_ref FROM content_automation_runs WHERE automation = 'weekly_tip' ORDER BY source_ref").pluck().all()).toEqual(['week:2026-W46', 'week:2026-W47']);
  });

  it("a demo-time jump of 7 days makes the next week's", async () => {
    const r = rig('2026-11-09T14:00:00.000Z'); // Monday 07:00
    switchAutomation(r.db, 'weekly_tip', true, { kind: 'system' });
    r.at('2026-11-09T15:30:00.000Z');
    expect(await r.run()).toEqual({ weekly_tip: 1 });
    // The practice clock jumps 7 days: the next tick, whenever it comes, makes the new week's tip.
    r.at('2026-11-16T20:00:00.000Z'); // Monday 13:00
    expect(await r.run()).toEqual({ weekly_tip: 1 });
    expect(r.db.prepare("SELECT source_ref FROM content_items WHERE source = 'tip' ORDER BY id").pluck().all()).toEqual(['2026-W46', '2026-W47']);
    // A jump of 14 days makes only the week it lands in, not the one skipped, and a week with number 53 wraps the 52 tips.
    r.at('2026-11-30T17:00:00.000Z'); // Monday 10:00, ISO week 49
    expect(await r.run()).toEqual({ weekly_tip: 1 });
    expect(r.db.prepare("SELECT source_ref FROM content_items WHERE source = 'tip' ORDER BY id").pluck().all()).toEqual(['2026-W46', '2026-W47', '2026-W49']);
    r.at('2027-01-04T17:00:00.000Z'); // Monday 10:00: 2026 has 53 ISO weeks; this is 2027-W01
    expect(await r.run()).toEqual({ weekly_tip: 1 });
    expect(r.db.prepare("SELECT source_ref, title FROM content_items WHERE source = 'tip' ORDER BY id DESC LIMIT 1").get()).toEqual({ source_ref: '2027-W01', title: 'Soft bristles are gentle' });
    r.at('2026-12-28T17:00:00.000Z'); // Monday 10:00: 2026-W53, index 53 % 52 = 1
    expect(await r.run()).toEqual({ weekly_tip: 1 });
    expect(r.db.prepare("SELECT source_ref, title FROM content_items WHERE source = 'tip' ORDER BY id DESC LIMIT 1").get()).toEqual({ source_ref: '2026-W53', title: 'Soft bristles are gentle' });
  });

  it('Run now ignores Monday 08:00, never the claim or on_since', async () => {
    const r = rig('2026-11-08T19:00:00.000Z'); // Sunday 12:00
    switchAutomation(r.db, 'weekly_tip', true, { kind: 'system' });
    // Monday 06:00, before the tip's time: the timer makes nothing, Run now makes the week's tip, and only once.
    r.at('2026-11-09T13:00:00.000Z');
    expect(await r.run()).toEqual({ weekly_tip: 0 });
    expect(await r.run('weekly_tip')).toEqual({ weekly_tip: 1 });
    expect(await r.run('weekly_tip')).toEqual({ weekly_tip: 0 });
    expect(r.tips()).toHaveLength(1);

    // Switched off and on again on Wednesday: the week began before on_since, so Run now makes nothing for it, and the
    // time it was off is not back-filled.
    r.at('2026-11-11T19:00:00.000Z');
    switchAutomation(r.db, 'weekly_tip', false, { kind: 'system' });
    switchAutomation(r.db, 'weekly_tip', true, { kind: 'system' });
    r.db.prepare("DELETE FROM content_automation_runs WHERE automation = 'weekly_tip'").run();
    expect(await r.run('weekly_tip')).toEqual({ weekly_tip: 0 });
    expect(r.tips()).toHaveLength(1);
  });

  it("a week is a source when on_since is at or before its Monday 08:00, to the minute", async () => {
    // Switched on at exactly 08:00 Monday: the week began at that instant, so it is not older than on_since.
    const at = rig('2026-11-09T15:00:00.000Z');
    switchAutomation(at.db, 'weekly_tip', true, { kind: 'system' });
    expect(await at.run()).toEqual({ weekly_tip: 1 });
    // One minute later is after it: the week's tip is older than on_since, and the next Monday's is not.
    const after = rig('2026-11-09T15:01:00.000Z');
    switchAutomation(after.db, 'weekly_tip', true, { kind: 'system' });
    expect(await after.run()).toEqual({ weekly_tip: 0 });
    expect(await after.run('weekly_tip')).toEqual({ weekly_tip: 0 });
  });
});
