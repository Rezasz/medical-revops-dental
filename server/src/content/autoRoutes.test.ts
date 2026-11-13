// FD-76's calendar and automations API through the real app. Names are invented. The clock is Monday 2026-11-09 at 10:00
// in Phoenix (17:00Z); real time follows it, so a Run now's minute is a step of the test's clock.
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';
import type { AutomationView, CalendarDay } from '../contracts.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
  setClockForTests(null);
});

// Sessions are real time, which this test's clock moves: a week outlasts its steps.
const WEEK = 7 * 86_400_000;
let clockMs = Date.parse('2026-11-09T17:00:00.000Z');
async function rig(startIso = '2026-11-09T17:00:00.000Z') {
  clockMs = Date.parse(startIso);
  setClockForTests(() => clockMs);
  t = await buildTestApp();
  const app = t;
  const admin = seedAgent(app.db, { first_name: 'Odo', last_name: 'Quarry', role: 'admin' });
  const staff = seedAgent(app.db, { first_name: 'Vela', last_name: 'Marsh', role: 'staff' });
  const as = (who: { id: number; role: 'admin' | 'staff' } | 'owner' | null) => {
    const cookie = who === null ? undefined : who === 'owner' ? authCookie(app.app, app.db, { role: 'admin' }, WEEK) : authCookie(app.app, app.db, { kind: 'staff', staff_id: who.id, role: who.role }, WEEK);
    return async <T = Record<string, unknown>>(method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown): Promise<{ status: number; body: T; raw: string }> => {
      const res = await app.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload !== undefined ? { payload: payload as object } : {}) });
      return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : {}) as T, raw: res.body };
    };
  };
  return { app, db: app.db, admin: as({ id: admin.id, role: 'admin' }), staff: as({ id: staff.id, role: 'staff' }), owner: as('owner'), anon: as(null), adminId: admin.id };
}
type Auto = { automation: AutomationView };

describe('the automations API', () => {
  it('lists every automation off, in order, for any signed-in user', async () => {
    const r = await rig();
    expect((await r.anon('GET', '/api/content/automations')).status).toBe(401);
    for (const who of [r.staff, r.admin, r.owner]) {
      const res = await who<{ automations: AutomationView[] }>('GET', '/api/content/automations');
      expect(res.status).toBe(200);
      expect(res.body.automations.map((a) => a.key)).toEqual(['review_to_post', 'blog_to_series', 'weekly_tip', 'closure_notice', 'consent_reel', 'top_ads']);
      expect(res.body.automations.map((a) => a.trigger)).toEqual([
        'When a 5★ review arrives → social post',
        'When a blog article is approved → 3-post social series',
        'Every Monday at 8:00 AM → oral-health tip',
        '7 days before a holiday or closure → notice',
        'When a patient signs photo consent → before-and-after reel',
        'Every Monday → turn your best ad into a post',
      ]);
      expect(res.body.automations[0]).toEqual({ key: 'review_to_post', label: '5★ review to post', trigger: expect.any(String), enabled: false, on_since: null, last_run_at: null, made_total: 0, made_30d: 0, last_error: null });
    }
  });

  it('only admins switch and run (staff 403)', async () => {
    const r = await rig();
    for (const [method, url, payload] of [['PUT', '/api/content/automations/weekly_tip', { enabled: true }], ['POST', '/api/content/automations/weekly_tip/run', undefined]] as const) {
      expect((await r.staff(method, url, payload)).status, `staff ${url}`).toBe(403);
      expect((await r.anon(method, url, payload)).status, `anon ${url}`).toBe(401);
    }
    expect(r.db.prepare('SELECT COUNT(*) FROM content_automations').pluck().get()).toBe(0);

    // An admin switches on: on_since is the practice clock's now. A repeat changes nothing; off clears on_since.
    const on = await r.admin<Auto>('PUT', '/api/content/automations/weekly_tip', { enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.automation).toMatchObject({ key: 'weekly_tip', enabled: true, on_since: '2026-11-09T17:00:00.000Z' });
    clockMs += 3_600_000;
    expect((await r.admin<Auto>('PUT', '/api/content/automations/weekly_tip', { enabled: true })).body.automation.on_since).toBe('2026-11-09T17:00:00.000Z');
    const off = await r.admin<Auto>('PUT', '/api/content/automations/weekly_tip', { enabled: false });
    expect(off.body.automation).toMatchObject({ enabled: false, on_since: null });
    // A later switch-on starts from then, not from the first one: no back-fill of the time it was off.
    clockMs += 3_600_000;
    expect((await r.admin<Auto>('PUT', '/api/content/automations/weekly_tip', { enabled: true })).body.automation.on_since).toBe('2026-11-09T19:00:00.000Z');
    // The owner is an admin too.
    expect((await r.owner<Auto>('PUT', '/api/content/automations/closure_notice', { enabled: true })).status).toBe(200);

    // Audited: the switches that changed something, the key only; the owner's as break-glass.
    const rows = r.db.prepare("SELECT action, actor_kind, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'content.automation_%' ORDER BY id").all();
    expect(rows).toEqual([
      { action: 'content.automation_on', actor_kind: 'staff', target_kind: 'content_automation', target_id: 'weekly_tip', detail: '{"automation":"weekly_tip"}' },
      { action: 'content.automation_off', actor_kind: 'staff', target_kind: 'content_automation', target_id: 'weekly_tip', detail: '{"automation":"weekly_tip"}' },
      { action: 'content.automation_on', actor_kind: 'staff', target_kind: 'content_automation', target_id: 'weekly_tip', detail: '{"automation":"weekly_tip"}' },
      { action: 'content.automation_on', actor_kind: 'break_glass', target_kind: 'content_automation', target_id: 'closure_notice', detail: '{"automation":"closure_notice"}' },
    ]);
    // Body: only `enabled`, a boolean.
    for (const bad of [{}, { enabled: 'yes' }, { enabled: true, extra: 1 }]) {
      const res = await r.admin('PUT', '/api/content/automations/weekly_tip', bad);
      expect([res.status, res.body]).toEqual([400, { error: 'invalid_request', message: expect.stringMatching(/^invalid: /) }]);
    }
  });

  it('Run now on an automation that is off is 409 automation_off', async () => {
    const r = await rig();
    const res = await r.admin('POST', '/api/content/automations/weekly_tip/run');
    expect([res.status, res.body]).toEqual([409, { error: 'automation_off' }]);
    // A refusal is not a run, and does not use the minute: switched on, the very next call runs.
    await r.admin('PUT', '/api/content/automations/weekly_tip', { enabled: true });
    expect((await r.admin('POST', '/api/content/automations/weekly_tip/run')).status).toBe(200);
  });

  it('a second Run now within a minute is 429', async () => {
    // Switched on on Sunday: this Monday 10:00 the tip is due, and Run now makes it; the claim means the 2nd makes none.
    const r = await rig('2026-11-08T19:00:00.000Z');
    await r.admin('PUT', '/api/content/automations/weekly_tip', { enabled: true });
    await r.admin('PUT', '/api/content/automations/review_to_post', { enabled: true });
    clockMs = Date.parse('2026-11-09T17:00:00.000Z');
    const first = await r.admin<{ automation: AutomationView; made: number }>('POST', '/api/content/automations/weekly_tip/run');
    expect(first.status).toBe(200);
    expect(first.body.made).toBe(1);
    expect(first.body.automation).toMatchObject({ key: 'weekly_tip', made_total: 1, made_30d: 1, last_error: null, last_run_at: '2026-11-09T17:00:00.000Z' });
    expect(r.db.prepare("SELECT COUNT(*) FROM content_items WHERE source = 'tip'").pluck().get()).toBe(1);

    clockMs += 59_999;
    const again = await r.admin('POST', '/api/content/automations/weekly_tip/run');
    expect([again.status, again.body]).toEqual([429, { error: 'rate_limited' }]);
    // Another automation has its own minute.
    expect((await r.admin('POST', '/api/content/automations/review_to_post/run')).status).toBe(200);
    clockMs += 1;
    const later = await r.admin<{ made: number }>('POST', '/api/content/automations/weekly_tip/run');
    expect([later.status, later.body.made]).toEqual([200, 0]);

    // Each run is audited with its count; the owner's would be break-glass.
    expect(r.db.prepare("SELECT target_id, detail FROM audit_log WHERE action = 'content.automation_run' ORDER BY id").all()).toEqual([
      { target_id: 'weekly_tip', detail: '{"automation":"weekly_tip","count":1}' },
      { target_id: 'review_to_post', detail: '{"automation":"review_to_post","count":0}' },
      { target_id: 'weekly_tip', detail: '{"automation":"weekly_tip","count":0}' },
    ]);
  });

  it("Run now's minute is real time: a demo-time jump does not open it", async () => {
    const r = await rig('2026-11-08T19:00:00.000Z');
    await r.admin('PUT', '/api/content/automations/weekly_tip', { enabled: true });
    expect((await r.admin('POST', '/api/content/automations/weekly_tip/run')).status).toBe(200);
    // The practice clock jumps an hour; real time has moved 0 ms. The minute is still closed.
    setDemoOffsetMs(3_600_000);
    expect([(await r.admin('POST', '/api/content/automations/weekly_tip/run')).status]).toEqual([429]);
    // Real time moves a minute (the practice clock with it): open again.
    clockMs += 60_000;
    expect((await r.admin('POST', '/api/content/automations/weekly_tip/run')).status).toBe(200);
  });

  it('an unknown key is 404', async () => {
    const r = await rig();
    for (const [method, url, payload] of [['PUT', '/api/content/automations/nope', { enabled: true }], ['POST', '/api/content/automations/nope/run', undefined], ['PUT', '/api/content/automations/fax_blast', { enabled: true }]] as const) {
      const res = await r.admin(method, url, payload);
      expect([res.status, res.body], url).toEqual([404, { error: 'not_found' }]);
    }
    // The admin guard comes first: a staff member is refused before the key is looked at.
    expect((await r.staff('PUT', '/api/content/automations/nope', { enabled: true })).status).toBe(403);
    expect(r.db.prepare('SELECT COUNT(*) FROM content_automations').pluck().get()).toBe(0);
  });
});

describe('the calendar API', () => {
  it('reads a week for any signed-in user: a date that is not a Monday reads as its own week; a malformed one is 400', async () => {
    const r = await rig();
    expect((await r.anon('GET', '/api/content/calendar')).status).toBe(401);
    const none = await r.staff<{ week: string; today: string; days: CalendarDay[]; ready_to_schedule: number }>('GET', '/api/content/calendar');
    expect(none.status).toBe(200);
    expect([none.body.week, none.body.today, none.body.days.map((d) => d.date), none.body.ready_to_schedule]).toEqual([
      '2026-11-09',
      '2026-11-09',
      ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'],
      0,
    ]);
    // Wednesday the 18th reads as the week of Monday the 16th; today stays today.
    const wed = await r.staff<{ week: string; today: string }>('GET', '/api/content/calendar?week=2026-11-18');
    expect([wed.status, wed.body.week, wed.body.today]).toEqual([200, '2026-11-16', '2026-11-09']);
    for (const bad of ['2026-13-01', '2026-02-30', 'tomorrow', '2026-11-1', '', '2026-11-09T00:00:00Z']) {
      const res = await r.staff('GET', `/api/content/calendar?week=${encodeURIComponent(bad)}`);
      expect([res.status, res.body], bad).toEqual([400, { error: 'invalid_request', message: 'invalid: week' }]);
    }
    expect((await r.staff('GET', '/api/content/calendar?week=2026-11-09&other=1')).status).toBe(400);
    // The owner reads it too; an item scheduled in the week is there.
    r.db.prepare("INSERT INTO content_items (type, title, body, channels, tags, status, source, ai, scheduled_for, created_at, updated_at) VALUES ('social_post', 'Tuesday post', 'A bright smile starts with a check-up. #smile', '[\"instagram\"]', '[]', 'scheduled', 'manual', 0, '2026-11-10T16:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')").run();
    const owner = await r.owner<{ days: CalendarDay[] }>('GET', '/api/content/calendar?week=2026-11-09');
    expect(owner.body.days[1]?.entries).toEqual([{ id: expect.any(Number), type: 'social_post', title: 'Tuesday post', channels: ['instagram'], status: 'scheduled', at: '2026-11-10T16:00:00.000Z' }]);
  });
});
