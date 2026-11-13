import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { NOW, openHistoryRig, SEED, type HistoryRig } from '../../test/history-rig.js';
import { buildApp } from '../app.js';
import { PRACTICE_TIME_ZONE, type ConversationActor, type LiveNow, type LiveReport } from '../contracts.js';
import { addEvent, recordInbound, recordOutbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { generateHistory } from '../demo/history/run.js';
import { realNowMs, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { resetPresence } from './presence.js';

// The clock is Tuesday 2026-11-10 10:00 in Phoenix; the default profile is Mon–Fri 07:30–16:30. Staff and patients are
// invented; the numbers are +1 602 555 01xx.
const TUE = '2026-11-10';
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
function at(date: string, time: string): void {
  const ms = phx(date, time).getTime();
  setClockForTests(() => ms);
}
const ASSISTANT: ConversationActor = { kind: 'assistant' };

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  resetPresence();
  setClockForTests(null);
});

async function rig(log?: CapturedLog) {
  at(TUE, '10:00');
  t = await buildTestApp(log ? { log: log.log } : {});
  const app = t.app;
  const db = t.db;
  const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Invented', title: 'Hygienist' });
  const admin = seedAgent(db, { first_name: 'Wren', last_name: 'Invented', role: 'admin' });
  createTeam(db, { key: 'front_office', name: 'Front office' });
  createTeam(db, { key: 'billing', name: 'Billing' });
  const cookies = {
    owner: authCookie(app, db, { kind: 'owner' }),
    admin: authCookie(app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    member: authCookie(app, db, { kind: 'staff', staff_id: quill.id, role: 'staff' }),
  };
  const get = <T>(url: string, cookie?: string) =>
    app.inject({ method: 'GET', url, ...(cookie ? { headers: { cookie } } : {}) }).then((res) => ({ status: res.statusCode, body: res.json() as T, text: res.body }));
  /** A patient message on its own thread, and what happens next, at the times given. */
  const thread = (n: number, date: string, time: string) => {
    at(date, time);
    const id = recordInbound(db, { channel: 'sms', address: `+160255501${String(n).padStart(2, '0')}`, body: 'hello there' }).conversation.id;
    return {
      id,
      assistantReplies(date2: string, time2: string) {
        at(date2, time2);
        recordOutbound(db, id, { body: 'hi', author: ASSISTANT, delivery: 'sent' });
      },
      handoff(team: string, date2: string, time2: string) {
        at(date2, time2);
        addEvent(db, id, 'handoff', { team, via: 'hours' }, ASSISTANT);
      },
    };
  };
  return { app, db, cookies, get, thread, quill, admin };
}

const BOTH = ['/api/reports/live/now', '/api/reports/live'] as const;

describe('reports routes', () => {
  it('any signed-in user reads both routes; signed out gets 401', async () => {
    const r = await rig();
    for (const url of BOTH) {
      for (const who of ['owner', 'admin', 'member'] as const) expect((await r.get(url, r.cookies[who])).status, `${url} as ${who}`).toBe(200);
      const out = await r.get(url);
      expect(out.status, `${url} signed out`).toBe(401);
      expect(out.body).toEqual({ error: 'unauthorized' });
    }
  });

  it('presets, custom ranges up to 92 days, and bad input gets 400', async () => {
    const r = await rig();
    // seven days is the default, and every preset ends today
    const range = async (q: string) => (await r.get<LiveReport>(`/api/reports/live${q}`, r.cookies.member)).body.range;
    expect(await range('')).toEqual({ from: '2026-11-04', to: TUE, days: 7 });
    expect(await range('?range=7d')).toEqual({ from: '2026-11-04', to: TUE, days: 7 });
    expect(await range('?range=today')).toEqual({ from: TUE, to: TUE, days: 1 });
    expect(await range('?range=30d')).toEqual({ from: '2026-10-12', to: TUE, days: 30 });
    expect(await range('?range=90d')).toEqual({ from: '2026-08-13', to: TUE, days: 90 });
    // a custom range: both ends, 92 days at most, no earlier than 400 days ago
    expect(await range('?from=2026-10-01&to=2026-10-31')).toEqual({ from: '2026-10-01', to: '2026-10-31', days: 31 });
    expect(await range('?from=2026-08-10&to=2026-11-09')).toEqual({ from: '2026-08-10', to: '2026-11-09', days: 92 });
    expect(await range('?from=2025-10-06&to=2025-10-10')).toEqual({ from: '2025-10-06', to: '2025-10-10', days: 5 });
    for (const q of [
      '?from=2026-08-09&to=2026-11-09', // 93 days
      '?from=2025-10-05&to=2025-10-10', // 401 days back
      '?range=14d',
      '?range=',
      '?from=2026-10-01',
      '?to=2026-10-31',
      '?from=2026-10-31&to=2026-10-01',
      '?from=2026-02-30&to=2026-03-02',
      '?range=7d&from=2026-10-01&to=2026-10-05',
      '?range=7d&other=1',
    ]) {
      const res = await r.get<{ error: string }>(`/api/reports/live${q}`, r.cookies.member);
      expect(res.status, q).toBe(400);
      expect(res.body, q).toEqual({ error: 'invalid_range' });
    }
  });

  it('the report adds up: traffic by practice hour, the peak, the after-hours share and who handled what', async () => {
    const r = await rig();
    const a = r.thread(1, TUE, '09:00'); // answered by the assistant
    a.assistantReplies(TUE, '09:00');
    const b = r.thread(2, TUE, '09:30'); // handed to billing
    b.handoff('billing', TUE, '09:31');
    const c = r.thread(3, '2026-11-09', '18:00'); // Monday evening, after hours, answered by the assistant
    c.assistantReplies('2026-11-09', '18:00');
    r.thread(4, '2026-11-02', '09:00'); // a week before: only the 30-day range holds it
    at(TUE, '10:00');

    const week = (await r.get<LiveReport>('/api/reports/live?range=7d', r.cookies.member)).body;
    expect(week.traffic).toHaveLength(24);
    expect(week.traffic.filter((h) => h.office + h.after_hours > 0)).toEqual([
      { hour: 9, office: 2, after_hours: 0 },
      { hour: 18, office: 0, after_hours: 1 },
    ]);
    expect(week.peak).toEqual({ weekday: 'tue', hour: 9, count: 2 });
    expect(week.after_hours_share).toBeCloseTo(1 / 3, 10);
    expect(week.handled.map((h) => [h.key, h.label, h.conversations, h.satisfaction])).toEqual([
      ['assistant', 'Assistant', 2, null],
      ['front_office', 'Front office', 0, null],
      ['billing', 'Billing', 1, null],
    ]);
    expect(week.demo).toBeNull();

    const month = (await r.get<LiveReport>('/api/reports/live?range=30d', r.cookies.member)).body;
    expect(month.traffic.reduce((n, h) => n + h.office + h.after_hours, 0)).toBe(4);
    expect(month.handled.find((h) => h.key === 'unrouted')?.conversations).toBe(1);

    const empty = (await r.get<LiveReport>('/api/reports/live?from=2026-10-01&to=2026-10-05', r.cookies.member)).body;
    expect(empty.peak).toBeNull();
    expect(empty.after_hours_share).toBeNull();
    expect(empty.handled.map((h) => h.key)).toEqual(['assistant', 'front_office', 'billing']);
  });

  it('the tiles and who is online, read now', async () => {
    const r = await rig();
    const a = r.thread(1, TUE, '09:00');
    a.handoff('front_office', TUE, '09:00'); // owes a first reply, due 09:15: breached at 10:00
    r.thread(2, TUE, '09:30');
    at(TUE, '10:00');
    // The member's request is the first this server has seen from anyone, and the owner's does not count.
    await r.get('/api/reports/live/now', r.cookies.owner);
    const res = await r.get<LiveNow>('/api/reports/live/now', r.cookies.member);
    expect(res.body.now).toBe(phx(TUE, '10:00').toISOString());
    expect(res.body.tiles).toEqual({ open: 2, unattended: 1, unattended_at_risk: 1, unassigned: 0, pending_approval: 0 });
    expect(res.body.online.map((p) => [p.name, p.title, p.state])).toEqual([
      ['Quill Invented', 'Hygienist', 'online'],
      ['Wren Invented', null, 'offline'],
    ]);
    // names and counts only: nothing of a patient
    expect(res.text).not.toContain('hello there');
    expect(res.text).not.toContain('+1602');
    expect(realNowMs()).toBe(phx(TUE, '10:00').getTime());

    // a jump of demo time moves `now` and the tiles, never who is online
    setDemoOffsetMs(3 * 3_600_000);
    const later = await r.get<LiveNow>('/api/reports/live/now', r.cookies.admin);
    expect(later.body.now).toBe(phx(TUE, '13:00').toISOString());
    expect(later.body.online.map((p) => [p.name, p.state])).toEqual([
      ['Quill Invented', 'online'],
      ['Wren Invented', 'online'],
    ]);
  });

  it('the demo notice is set when history falls in the range', async () => {
    const r = await rig();
    const a = r.thread(1, TUE, '09:00');
    r.thread(2, '2026-10-20', '09:00');
    r.db.prepare('UPDATE conversations SET demo = 1 WHERE id = ?').run(a.id);
    at(TUE, '10:00');
    const notice = async (q: string) => (await r.get<LiveReport>(`/api/reports/live${q}`, r.cookies.member)).body.demo;
    expect(await notice('?range=7d')).toEqual({ from: '2026-11-04', to: TUE, conversations: 1, calls: 0 });
    expect(await notice('?range=today')).toEqual({ from: TUE, to: TUE, conversations: 1, calls: 0 });
    // a range that holds the unflagged thread alone has no note
    expect(await notice('?from=2026-10-15&to=2026-10-25')).toBeNull();
    expect(await notice('?from=2026-10-01&to=2026-10-05')).toBeNull();
  });

  it('a range holding more than 20 000 episodes gets 400 range_too_big', async () => {
    const r = await rig();
    const at0 = phx('2026-11-08', '09:00').toISOString();
    r.db
      .transaction(() => {
        const conv = r.db.prepare("INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', ?, ?, ?, ?)");
        const ev = r.db.prepare("INSERT INTO conversation_events (conversation_id, at, actor_kind, type) VALUES (?, ?, 'patient', 'created')");
        for (let i = 0; i < 20_001; i += 1) ev.run(Number(conv.run(`bulk-${i}`, at0, at0, at0).lastInsertRowid), at0);
      })
      .immediate();
    const res = await r.get<{ error: string }>('/api/reports/live?range=7d', r.cookies.member);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'range_too_big' });
    // outside the busy days it answers
    expect((await r.get('/api/reports/live?from=2026-10-01&to=2026-10-05', r.cookies.member)).status).toBe(200);
  });

  it('logs carry the route, status and milliseconds only', async () => {
    const log = captureLogger();
    const r = await rig(log);
    const a = r.thread(1, TUE, '09:00');
    a.assistantReplies(TUE, '09:01');
    at(TUE, '10:00');
    await r.get('/api/reports/live/now', r.cookies.member);
    await r.get('/api/reports/live?range=7d', r.cookies.member);
    await r.get('/api/reports/live?range=nope', r.cookies.member);

    const lines = log.lines().filter((l) => l.msg === 'report');
    expect(lines.map((l) => Object.keys(l).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg'].includes(k)).sort())).toEqual([
      ['ms', 'route', 'status'],
      ['episodes', 'ms', 'route', 'status'],
      ['ms', 'route', 'status'],
    ]);
    expect(lines.map((l) => [l.route, l.status])).toEqual([
      ['GET /api/reports/live/now', 200],
      ['GET /api/reports/live', 200],
      ['GET /api/reports/live', 400],
    ]);
    expect(lines[1]!.episodes).toBe(1);
    expect(lines.every((l) => typeof l.ms === 'number' && l.ms >= 0)).toBe(true);
    for (const text of ['Quill', 'Wren', 'Invented', 'Hygienist', 'hello there', '+1602', 'Front office', 'nope']) expect(log.text(), text).not.toContain(text);
  });
});

// ───────────── the bound ─────────────

// A 90-day report over FD-78's 91-day history answers in under 400 ms at p95. The history is written once, in a hook;
// the reports are timed through the app over the real database, and the figures are printed beside the bound.
describe('the bound', () => {
  const BOUND_MS = 400;
  const RUNS = 25;
  let history: HistoryRig;
  let app: FastifyInstance;
  let cleanup: () => Promise<void>;
  let cookie: string;
  beforeAll(async () => {
    history = await openHistoryRig();
    const fresh = history.fresh();
    await generateHistory(fresh.deps, { seed: SEED, days: 91, actor: { kind: 'system' } });
    app = await buildApp(fresh.deps);
    await app.ready();
    cookie = authCookie(app, fresh.deps.db, { kind: 'owner' });
    cleanup = async () => {
      await app.close();
      await fresh.cleanup();
    };
  }, 90_000);
  afterAll(async () => {
    await cleanup?.();
    await history?.close();
  });

  it("a 90-day report on FD-78's history stays inside its bound", async () => {
    freezeClock(NOW);
    const ask = async () => {
      const started = performance.now();
      const res = await app.inject({ method: 'GET', url: '/api/reports/live?range=90d', headers: { cookie } });
      return { ms: performance.now() - started, res };
    };
    // two untimed reports warm the statements; then the timed ones
    await ask();
    const warm = await ask();
    expect(warm.res.statusCode).toBe(200);
    const body = warm.res.json() as LiveReport;
    expect(body.range.days).toBe(90);
    // the history is in it: a real figure, not an empty range
    const episodes = body.traffic.reduce((n, h) => n + h.office + h.after_hours, 0);
    expect(episodes).toBeGreaterThan(500);
    expect(body.demo).not.toBeNull();

    const times: number[] = [];
    for (let i = 0; i < RUNS; i += 1) times.push((await ask()).ms);
    const sorted = [...times].sort((x, y) => x - y);
    const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1]!;
    const median = sorted[sorted.length >> 1]!;
    console.log(`90d report over ${episodes} episodes, ${RUNS} runs: min ${sorted[0]!.toFixed(1)} ms, median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${sorted[sorted.length - 1]!.toFixed(1)} ms (bound: p95 under ${BOUND_MS} ms)`);
    expect(p95).toBeLessThan(BOUND_MS);
  });
});
