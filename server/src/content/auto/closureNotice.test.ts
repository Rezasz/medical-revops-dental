// FD-76's closure notice over a real database: the practice profile's holidays, grouped, 7 days ahead, fixed text. Names
// are invented. The default profile is Mon-Fri 07:30-16:30 with the weekend closed; Phoenix is UTC-7 all year.
import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, type TestDeps, type TmpDb } from '../../../test/helpers.js';
import { setClockForTests } from '../../lib/clock.js';
import { getPracticeProfile, savePracticeProfile } from '../../practice/profile.js';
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

/** Noon in Phoenix (19:00Z) on a date. */
const noon = (date: string): string => `${date}T19:00:00.000Z`;

function rig(startIso: string, holidays: string[]) {
  let clockMs = Date.parse(startIso);
  setClockForTests(() => clockMs);
  made = makeDeps();
  const { deps } = made;
  savePracticeProfile(deps.db, { ...getPracticeProfile(deps.db), holidays });
  const signal = new AbortController().signal;
  return {
    deps,
    db: deps.db,
    at: (iso: string) => void (clockMs = Date.parse(iso)),
    run: (only?: string) => runAutomations(deps, new Date(clockMs), signal, only),
    notices: () => deps.db.prepare("SELECT id FROM content_items WHERE source = 'closure' ORDER BY id").pluck().all() as number[],
  };
}

describe('the closure notice', () => {
  it('Thanksgiving and the day after make one notice 7 days before, naming the reopening time', async () => {
    const r = rig(noon('2026-11-18'), ['2026-11-26', '2026-11-27']);
    switchAutomation(r.db, 'closure_notice', true, { kind: 'system' });
    // 8 days ahead: not yet. 7 days ahead (the 19th): the notice, one for the two days together.
    expect(await r.run()).toEqual({ closure_notice: 0 });
    r.at(noon('2026-11-19'));
    expect(await r.run()).toEqual({ closure_notice: 1 });
    const [id] = r.notices();
    const item = getItem(r.db, id!)!;
    // The text is word for word, written here and never read from the module. The reopening is Monday the 30th at 7:30.
    expect(item.title).toBe('Closed Thursday, Nov 26 through Friday, Nov 27');
    expect(item.body).toBe(
      "Atlantic Dental will be closed Thursday, Nov 26 through Friday, Nov 27. We'll be back Monday, Nov 30 at 7:30 AM. For a dental emergency, call (602) 555-0100 for instructions.",
    );
    expect(item).toMatchObject({ type: 'social_post', channels: ['facebook', 'instagram', 'google_business'], source: 'closure', source_ref: '2026-11-26', source_label: 'Closure notice', ai: false, status: 'in_review', hits: [] });
    expect(r.deps.chatModel).toMatchObject({ requests: [] });

    // Every later tick, up to the day itself, makes nothing more; so does the day itself, which has begun.
    for (const day of ['2026-11-20', '2026-11-25']) {
      r.at(noon(day));
      expect(await r.run(), day).toEqual({ closure_notice: 0 });
    }
    r.at(noon('2026-11-26'));
    expect(await r.run()).toEqual({ closure_notice: 0 });
    expect(r.notices()).toHaveLength(1);
    expect(r.db.prepare("SELECT source_ref FROM content_automation_runs WHERE automation = 'closure_notice'").pluck().all()).toEqual(['closure:2026-11-26']);
  });

  it('a single day, a holiday around a weekend, and a closure already begun', async () => {
    // Friday Nov 27 and Monday Nov 30 with the weekend between them are one closure; a Friday on its own closes alone.
    const r = rig(noon('2026-11-20'), ['2026-11-27', '2026-11-30', '2026-12-18']);
    switchAutomation(r.db, 'closure_notice', true, { kind: 'system' });
    expect(await r.run()).toEqual({ closure_notice: 1 });
    expect(getItem(r.db, r.notices()[0]!)!.body).toBe(
      "Atlantic Dental will be closed Friday, Nov 27 through Monday, Nov 30. We'll be back Tuesday, Dec 1 at 7:30 AM. For a dental emergency, call (602) 555-0100 for instructions.",
    );
    r.at(noon('2026-12-11'));
    expect(await r.run()).toEqual({ closure_notice: 1 });
    expect(getItem(r.db, r.notices()[1]!)!.body).toBe(
      "Atlantic Dental will be closed Friday, Dec 18. We'll be back Monday, Dec 21 at 7:30 AM. For a dental emergency, call (602) 555-0100 for instructions.",
    );

    // Switched on in the middle of a closure: the closure has begun, so it makes none, and takes no claim.
    const late = rig(noon('2026-11-27'), ['2026-11-26', '2026-11-27']);
    switchAutomation(late.db, 'closure_notice', true, { kind: 'system' });
    expect(await late.run()).toEqual({ closure_notice: 0 });
    expect(late.db.prepare('SELECT COUNT(*) FROM content_automation_runs').pluck().get()).toBe(0);

    // Switched on 3 days before: an upcoming closure is not older than on_since, so it is made at the next tick.
    const near = rig(noon('2026-11-23'), ['2026-11-26', '2026-11-27']);
    switchAutomation(near.db, 'closure_notice', true, { kind: 'system' });
    expect(await near.run()).toEqual({ closure_notice: 1 });
  });

  it('weekends make none', async () => {
    // The default profile closes Saturday and Sunday, and no holiday is set: no day of any week is a closure.
    const r = rig(noon('2026-11-09'), []);
    switchAutomation(r.db, 'closure_notice', true, { kind: 'system' });
    for (const day of ['2026-11-09', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-20', '2026-11-27']) {
      r.at(noon(day));
      expect(await r.run(), day).toEqual({ closure_notice: 0 });
    }
    expect(r.notices()).toEqual([]);
    // A holiday on a Wednesday does not make the weekend before it part of the notice.
    savePracticeProfile(r.db, { ...getPracticeProfile(r.db), holidays: ['2026-12-23'] });
    r.at(noon('2026-12-17'));
    expect(await r.run()).toEqual({ closure_notice: 1 });
    expect(getItem(r.db, r.notices()[0]!)!.body).toMatch(/^Atlantic Dental will be closed Wednesday, Dec 23\. We'll be back Thursday, Dec 24 at 7:30 AM\./);
  });
});
