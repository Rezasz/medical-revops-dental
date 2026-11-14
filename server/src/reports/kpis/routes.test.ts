import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type CapturedLog, type TestApp } from '../../../test/helpers.js';
import { NOW, openHistoryRig, SEED, type HistoryRig } from '../../../test/history-rig.js';
import { buildApp } from '../../app.js';
import type { ConnectorRegistry } from '../../connectors/registry.js';
import { PRACTICE_TIME_ZONE, type ArAgingBody, type ConversationActor, type KpiReport } from '../../contracts.js';
import { addEvent, recordInbound, recordOutbound } from '../../conversations/core.js';
import { saveRun } from '../../dailyReports/store.js';
import { generateHistory } from '../../demo/history/run.js';
import { setClockForTests } from '../../lib/clock.js';
import { zonedInstant } from '../../lib/time.js';

// The clock is Tuesday 2026-11-10 10:00 in Phoenix. Staff and patients are invented: +1 602 555 05xx.
const TUE = '2026-11-10';
const phx = (date: string, time: string): number => zonedInstant(date, time.slice(0, 5), PRACTICE_TIME_ZONE).getTime() + (time.length > 5 ? Number(time.slice(6)) * 1000 : 0);
const at = (date: string, time: string): void => setClockForTests(() => phx(date, time));
const ASSISTANT: ConversationActor = { kind: 'assistant' };
const URL = '/api/reports/kpis';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  setClockForTests(null);
});

async function rig(log?: CapturedLog, connectors?: ConnectorRegistry) {
  at(TUE, '10:00');
  t = await buildTestApp({ ...(log ? { log: log.log } : {}), ...(connectors ? { connectors } : {}) });
  const app = t.app;
  const db = t.db;
  const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Invented' });
  const wren = seedAgent(db, { first_name: 'Wren', last_name: 'Invented', role: 'admin' });
  const cookies = {
    owner: authCookie(app, db, { kind: 'owner' }),
    admin: authCookie(app, db, { kind: 'staff', staff_id: wren.id, role: 'admin' }),
    member: authCookie(app, db, { kind: 'staff', staff_id: quill.id, role: 'staff' }),
  };
  const get = <T>(url: string, cookie?: string) =>
    app.inject({ method: 'GET', url, ...(cookie ? { headers: { cookie } } : {}) }).then((res) => ({ status: res.statusCode, body: res.json() as T }));
  let n = 0;
  /** A patient's first message at a time, and the assistant's reply to it when asked. */
  const thread = (date: string, time: string, answered: boolean): void => {
    n += 1;
    at(date, time);
    const id = recordInbound(db, { channel: 'sms', address: `+160255505${String(n).padStart(2, '0')}`, body: 'hello there' }).conversation.id;
    if (answered) {
      at(date, `${time}:05`);
      recordOutbound(db, id, { body: 'ok', author: ASSISTANT, delivery: 'sent' });
    } else {
      addEvent(db, id, 'handoff', { team: 'front_office', via: 'hours' }, ASSISTANT);
    }
    at(TUE, '10:00');
  };
  return { app, db, cookies, get, thread };
}

// the registry's 25 KPIs, in the plan table's order, written here and not read from the registry
const KEYS = [
  'containment',
  'transfer_rate',
  'assistant_reply',
  'person_reply',
  'new_patient_conversion',
  'emergency_conversion',
  'recall_population',
  'recall_conversion',
  'unscheduled_treatment',
  'treatment_conversion',
  'eligibility_automation',
  'prior_auth_turnaround',
  'fill_rate',
  'no_show_rate',
  'cancellation_rate',
  'chair_hours',
  'open_chair_time',
  'ar_over',
  'cost_per_booked',
  'rating',
  'review_reply_time',
  'review_requests',
  'website_conversion',
  'content_per_week',
  'visibility',
];

describe('GET /api/reports/kpis', () => {
  it('admins and the owner read; staff 403; signed out 401', async () => {
    const r = await rig();
    for (const who of ['owner', 'admin'] as const) {
      const res = await r.get<KpiReport>(URL, r.cookies[who]);
      expect(res.status, who).toBe(200);
      // the default range is 7 days ending today; every KPI answers, and none is a bare zero
      expect(res.body.range, who).toEqual({ from: '2026-11-04', to: TUE, days: 7 });
      expect(res.body.kpis.map((k) => k.key), who).toEqual(KEYS);
      expect(res.body.demo, who).toBeNull();
      expect(Object.keys(res.body.charts).sort(), who).toEqual(['ar_aging', 'calls_by_outcome', 'containment_weekly', 'site_trend', 'treatment_funnel']);
    }
    const staff = await r.get<{ error: string }>(URL, r.cookies.member);
    expect(staff.status).toBe(403);
    expect(staff.body).toEqual({ error: 'forbidden' });
    const out = await r.get<{ error: string }>(URL);
    expect(out.status).toBe(401);
    expect(out.body).toEqual({ error: 'unauthorized' });
  });

  it('only 7d, 30d and 90d: today, a custom range or another key is 400 invalid_range', async () => {
    const log = captureLogger();
    const r = await rig(log);
    const range = async (q: string) => (await r.get<KpiReport>(`${URL}${q}`, r.cookies.admin)).body.range;
    expect(await range('')).toEqual({ from: '2026-11-04', to: TUE, days: 7 });
    expect(await range('?range=7d')).toEqual({ from: '2026-11-04', to: TUE, days: 7 });
    expect(await range('?range=30d')).toEqual({ from: '2026-10-12', to: TUE, days: 30 });
    expect(await range('?range=90d')).toEqual({ from: '2026-08-13', to: TUE, days: 90 });
    for (const q of ['?range=today', '?from=2026-10-01&to=2026-10-31', '?range=1y', '?range=', '?range=14d', '?range=7d&other=1', '?other=1', '?range=7d&range=30d', '?from=2026-11-01', '?range=7d&from=2026-10-01&to=2026-10-05']) {
      const res = await r.get<{ error: string }>(`${URL}${q}`, r.cookies.admin);
      expect(res.status, q).toBe(400);
      expect(res.body, q).toEqual({ error: 'invalid_range' });
    }
    // one info line per answer: the route, the status, milliseconds and the counts of figures and unavailable ones
    const lines = log.lines().filter((l) => l.msg === 'report');
    expect(lines.map((l) => [l.route, l.status])).toEqual([...Array(4).fill([`GET ${URL}`, 200]), ...Array(10).fill([`GET ${URL}`, 400])]);
    expect(lines.every((l) => typeof l.ms === 'number' && typeof l.ok === 'number' && typeof l.unavailable === 'number')).toBe(true);
    // on an empty practice three figures are counts, and 0 is a value: the recall population, the review requests and the
    // posts a week. The other 22 have nothing to count, no report yet, or no connector.
    expect(lines[0]).toMatchObject({ ok: 3, unavailable: 22 });
    expect(lines[4]).toMatchObject({ ok: 0, unavailable: 0 });
    for (const text of ['Quill', 'Wren', 'Invented', 'hello there', '+1602']) expect(log.text(), text).not.toContain(text);
  });

  it('previous is null when the previous period starts before the data', async () => {
    const r = await rig();
    // the previous 7 days are 2026-10-28 to 2026-11-03: five conversations, two answered by the assistant
    r.thread('2026-10-30', '09:00', true);
    r.thread('2026-10-31', '09:00', true);
    r.thread('2026-11-01', '09:00', false);
    r.thread('2026-11-02', '09:00', false);
    r.thread('2026-11-03', '09:00', false);
    // and this week's five, four answered
    r.thread('2026-11-04', '09:00', true);
    r.thread('2026-11-05', '09:00', true);
    r.thread('2026-11-06', '09:00', true);
    r.thread('2026-11-09', '09:00', true);
    r.thread('2026-11-10', '09:00', false);
    const containment = async () => {
      const view = (await r.get<KpiReport>(URL, r.cookies.admin)).body.kpis.find((k) => k.key === 'containment');
      expect(view, 'containment is in the report').toBeDefined();
      return view!.value;
    };

    // the first conversation is 2026-10-30, after the previous period began: nothing to compare with, not a zero
    expect(await containment()).toMatchObject({ state: 'ok', value: 80, numerator: 4, denominator: 5, previous: null });
    // a conversation from September: the previous period is covered, and its figure is the week's own, 2 of 5
    r.thread('2026-09-15', '09:00', true);
    expect(await containment()).toMatchObject({ state: 'ok', value: 80, previous: 40 });
    // a KPI of another window has none, whatever the data covers
    const body = (await r.get<KpiReport>(URL, r.cookies.admin)).body;
    expect(body.kpis.find((k) => k.key === 'recall_population')?.value).toMatchObject({ state: 'ok', previous: null });
  });
  it('a missing connector gives unavailable cards, not an error', async () => {
    const r = await rig();
    const res = await r.get<KpiReport>(URL, r.cookies.admin);
    expect(res.status).toBe(200);
    // the five figures that need a connector say which one; no other figure does, since our own tables count the rest
    const noConnector = Object.fromEntries(res.body.kpis.flatMap((k) => (k.value.state === 'unavailable' && k.value.reason === 'no_connector' ? [[k.key, k.value.detail]] : [])));
    expect(noConnector).toEqual({
      open_chair_time: 'Connect Dentrix to see this',
      cost_per_booked: 'Connect an ad account to see this',
      rating: 'Connect a review site to see this',
      review_reply_time: 'Connect a review site to see this',
      visibility: 'Connect visibility tracking to see this',
    });
    // none of them failed, and no KPI failed or timed out at all
    expect(res.body.kpis.filter((k) => k.value.state === 'unavailable' && (k.value.reason === 'failed' || k.value.reason === 'timed_out')).map((k) => k.key)).toEqual([]);
    // the two reports that have not run say so, in words
    const reason = (key: string) => res.body.kpis.find((k) => k.key === key)?.value;
    expect(reason('ar_over')).toEqual({ state: 'unavailable', reason: 'no_report', detail: 'The AR aging report first runs at 6:00 AM on a weekday' });
    expect(reason('unscheduled_treatment')).toMatchObject({ state: 'unavailable', reason: 'no_report' });
  });

  it("the AR and site charts read the latest report and the site's trend", async () => {
    const r = await rig();
    const empty = (await r.get<KpiReport>(URL, r.cookies.admin)).body.charts;
    // no report: no chart. The site's trend is 30 practice days, today the last, all at 0.
    expect(empty.ar_aging).toBeNull();
    expect(empty.site_trend).toHaveLength(30);
    expect(empty.site_trend![0]).toEqual({ day: '2026-10-12', visitors: 0, bookings: 0 });
    expect(empty.site_trend![29]).toEqual({ day: TUE, visitors: 0, bookings: 0 });

    const buckets: ArAgingBody['buckets'] = [
      { bucket: 'd0_30', cents: 5_000_000, accounts: 9, change_cents: null },
      { bucket: 'd31_60', cents: 400_000, accounts: 4, change_cents: 10_000 },
      { bucket: 'd61_90', cents: 300_000, accounts: 3, change_cents: null },
      { bucket: 'd90_plus', cents: 300_000, accounts: 2, change_cents: -5_000 },
    ];
    const save = (day: string, b: ArAgingBody['buckets']): void =>
      saveRun(r.db, { key: 'ar_aging', day, prepared_at: new Date(phx(day, '06:00')).toISOString(), ms: 5, body: { as_of: day, buckets: b, total_cents: b.reduce((n, x) => n + x.cents, 0), oldest: [] } satisfies ArAgingBody, sources: [], demo_night: false });
    save('2026-11-06', buckets.map((b) => ({ ...b, cents: 1 })));
    save('2026-11-09', buckets);
    save('2026-11-11', buckets.map((b) => ({ ...b, cents: 2 }))); // a day that has not come
    r.db.prepare('INSERT INTO site_daily (day, page_id, views, visitors, bookings) VALUES (?, 0, 20, 10, 1), (?, 0, 60, 30, 3)').run('2026-11-04', TUE);
    const charts = (await r.get<KpiReport>(URL, r.cookies.admin)).body.charts;
    expect(charts.ar_aging).toEqual(buckets);
    expect(charts.site_trend).toHaveLength(30);
    expect(charts.site_trend!.filter((p) => p.visitors > 0)).toEqual([
      { day: '2026-11-04', visitors: 10, bookings: 1 },
      { day: TUE, visitors: 30, bookings: 3 },
    ]);
  });

  it('a connector that hangs times out at 5 s and the rest still answer', async () => {
    // Every role is a Dentrix, an ad platform and the rest that accept the call and never answer
    const hanging = { call: () => new Promise<never>(() => {}), listServerTools: async () => [] };
    const connectors: ConnectorRegistry = { forRole: (() => hanging) as unknown as ConnectorRegistry['forRole'], status: () => [], reload: () => {}, close: async () => {} };
    const log = captureLogger();
    const r = await rig(log, connectors);
    // five conversations the assistant answered, so containment has something to count
    for (const date of ['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10']) r.thread(date, '09:00', true);

    const started = performance.now();
    const res = await r.get<KpiReport>(URL, r.cookies.admin);
    const took = performance.now() - started;
    expect(res.status).toBe(200);
    const view = (key: string) => res.body.kpis.find((k) => k.key === key)?.value;
    expect(view('open_chair_time')).toEqual({ state: 'unavailable', reason: 'timed_out', detail: "Dentrix didn't answer in time" });
    expect(view('cost_per_booked')).toEqual({ state: 'unavailable', reason: 'timed_out', detail: "The ad platform didn't answer in time" });
    // our own tables answer whatever the connectors do
    expect(view('containment')).toMatchObject({ state: 'ok', value: 100, numerator: 5, denominator: 5 });
    expect(res.body.kpis.filter((k) => k.value.state === 'unavailable' && k.value.reason === 'timed_out').map((k) => k.key)).toEqual(['open_chair_time', 'cost_per_booked']);
    // the limit is 5 s, in parallel: the answer comes at about 5 s and not at 10
    console.log(`two hung connectors: the report answered in ${took.toFixed(0)} ms (limit 5000 ms, in parallel)`);
    expect(took).toBeGreaterThanOrEqual(4900);
    expect(took).toBeLessThan(6500);
    // one warn line each, by key and reason; the connector's own words are not in the log
    const warns = log.lines().filter((l) => l.msg === 'kpi unavailable' && l.reason === 'timed_out');
    expect(warns.map((l) => l.kpi).sort()).toEqual(['cost_per_booked', 'open_chair_time']);
  }, 20_000);
});

// ───────────── the bound ─────────────

// A 90-day report over FD-102's growth rig, 91 days of history, with the mocks local. The history is written once, in a
// hook, whose time is unbounded; the reports are timed through the app over the real database, and the figures are
// printed beside the bound.
describe('the bound', () => {
  const BOUND_MS = 1500;
  const RUNS = 10;
  let history: HistoryRig;
  let app: FastifyInstance;
  let cleanup: () => Promise<void>;
  let cookie: string;
  beforeAll(async () => {
    history = await openHistoryRig({ growth: true });
    const fresh = history.fresh();
    await generateHistory(fresh.deps, { seed: SEED, days: 91, actor: { kind: 'system' } });
    app = await buildApp(fresh.deps);
    await app.ready();
    cookie = authCookie(app, fresh.deps.db, { kind: 'owner' });
    cleanup = async () => {
      await app.close();
      await fresh.cleanup();
    };
  }, 180_000);
  afterAll(async () => {
    await cleanup?.();
    await history?.close();
  });

  it('90 days on history stays inside its bound', async () => {
    freezeClock(NOW);
    const ask = async () => {
      const started = performance.now();
      const res = await app.inject({ method: 'GET', url: '/api/reports/kpis?range=90d', headers: { cookie } });
      return { ms: performance.now() - started, res };
    };
    // two untimed reports warm the statements and the platforms' caches; then the timed ones
    await ask();
    const warm = await ask();
    expect(warm.res.statusCode).toBe(200);
    const body = warm.res.json() as KpiReport;
    expect(body.range.days).toBe(90);
    // the history is in it: a real figure over more than 500 conversations, and the demo label
    const containment = body.kpis.find((k) => k.key === 'containment')?.value;
    expect(containment?.state === 'ok' && containment.denominator).toBeGreaterThan(500);
    expect(body.demo).not.toBeNull();

    const times: number[] = [];
    for (let i = 0; i < RUNS; i += 1) times.push((await ask()).ms);
    const sorted = [...times].sort((x, y) => x - y);
    const median = sorted[sorted.length >> 1]!;
    console.log(`90d KPI report over ${RUNS} runs: min ${sorted[0]!.toFixed(1)} ms, median ${median.toFixed(1)} ms, max ${sorted[sorted.length - 1]!.toFixed(1)} ms (bound: the slowest under ${BOUND_MS} ms)`);
    expect(sorted[sorted.length - 1]!).toBeLessThan(BOUND_MS);
  });
});
