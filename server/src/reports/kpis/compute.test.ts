import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, makeDeps, type CapturedLog, type TestDeps } from '../../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type ConversationActor, type KpiValue } from '../../contracts.js';
import { addEvent, recordInbound, recordOutbound } from '../../conversations/core.js';
import { setClockForTests } from '../../lib/clock.js';
import { localParts, zonedInstant } from '../../lib/time.js';
import { ReportsError } from '../episodes.js';
import { parseReportRange, type Range } from '../range.js';
import { kpiReport } from './compute.js';
import { KPIS, type KpiDef } from './registry.js';
import { okValue, unavailable } from './values.js';

// Friday 2026-11-13 12:00 in Phoenix. Patients are invented: +1 602 555 04xx.
const phx = (date: string, time: string): Date => zonedInstant(date, time.slice(0, 5), PRACTICE_TIME_ZONE);
const NOW = phx('2026-11-13', '12:00');
const ASSISTANT: ConversationActor = { kind: 'assistant' };
// a Range of its own each time: the report caches what it reads by the Range object, and a test's database is its own
const r7 = (): Range => parseReportRange({ range: '7d' }, '2026-11-13')!;

const made: ReturnType<typeof makeDeps>[] = [];
function rig(log?: CapturedLog): TestDeps {
  const m = makeDeps(log ? { log: log.log } : {});
  made.push(m);
  return m.deps;
}
afterEach(() => {
  for (const m of made.splice(0)) m.tmp.cleanup();
  setClockForTests(null);
});

let phone = 0;
/** A patient's first message at a UTC instant; the assistant's reply to it, and a hand-off, when asked. */
function convo(deps: TestDeps, startIso: string, how: 'assistant' | 'handoff' | 'none' = 'none'): number {
  setClockForTests(() => Date.parse(startIso));
  phone += 1;
  const id = recordInbound(deps.db, { channel: 'sms', address: `+160255504${String(phone).padStart(2, '0')}`, body: 'hello there' }).conversation.id;
  setClockForTests(() => Date.parse(startIso) + 5000);
  if (how === 'assistant') recordOutbound(deps.db, id, { body: 'ok', author: ASSISTANT, delivery: 'sent' });
  if (how === 'handoff') addEvent(deps.db, id, 'handoff', { team: 'front_office', via: 'hours' }, ASSISTANT);
  return id;
}

const stub = (key: string, over: Partial<KpiDef> = {}): KpiDef => ({
  key,
  group: 'front_desk',
  label: key,
  how: 'A stub for a test.',
  window: 'range',
  better: null,
  noun: null,
  source: 'Test',
  compute: async () => okValue(1, 'count'),
  ...over,
});
const valueOf = (report: { kpis: { key: string; value: KpiValue }[] }, key: string): KpiValue => {
  const view = report.kpis.find((k) => k.key === key);
  expect(view, `${key} is in the report`).toBeDefined();
  return view!.value;
};

describe('kpiReport', () => {
  it('a KPI that throws answers unavailable, and the log carries its key and error class only', async () => {
    class InventedFailure extends Error {}
    const log = captureLogger();
    const deps = rig(log);
    const defs = [
      stub('boom', {
        compute: async () => {
          throw new InventedFailure('Wren Invented owes $4,200');
        },
      }),
      // a def that throws before it returns a promise is the same
      stub('sync_boom', {
        compute: () => {
          throw new TypeError('Quill Invented 4200');
        },
      }),
      stub('too_big', {
        compute: async () => {
          throw new ReportsError('range_too_big');
        },
      }),
      stub('fine'),
    ];
    const report = await kpiReport(deps, r7(), NOW, new AbortController().signal, defs);

    // the response is whole: one view per def, in order, and the others still answer
    expect(report.kpis.map((k) => k.key)).toEqual(['boom', 'sync_boom', 'too_big', 'fine']);
    expect(valueOf(report, 'boom')).toEqual({ state: 'unavailable', reason: 'failed', detail: "Couldn't count this right now" });
    expect(valueOf(report, 'sync_boom')).toEqual({ state: 'unavailable', reason: 'failed', detail: "Couldn't count this right now" });
    expect(valueOf(report, 'too_big')).toEqual({ state: 'unavailable', reason: 'failed', detail: 'This range holds too many conversations to count' });
    expect(valueOf(report, 'fine')).toMatchObject({ state: 'ok', value: 1 });

    // one warn line each: the key, the reason, the error's class and milliseconds
    const warns = log.lines().filter((l) => l.level === 40);
    expect(warns.map((l) => [l.kpi, l.reason, l.err_class]).sort()).toEqual([
      ['boom', 'failed', 'InventedFailure'],
      ['sync_boom', 'failed', 'TypeError'],
      ['too_big', 'failed', 'ReportsError'],
    ]);
    expect(warns.every((l) => typeof l.ms === 'number' && l.ms >= 0)).toBe(true);
    for (const text of ['Wren', 'Invented owes', '4,200', '4200', 'Quill']) expect(log.text(), text).not.toContain(text);
  });

  it('a caller that goes away answers every unfinished KPI timed_out without waiting for it', async () => {
    const log = captureLogger();
    const deps = rig(log);
    const never = (): Promise<KpiValue> => new Promise(() => {});
    const gone = new AbortController();
    const started = performance.now();
    const pending = kpiReport(deps, r7(), NOW, gone.signal, [stub('hangs', { compute: never }), stub('open_chair_time', { compute: never }), stub('cost_per_booked', { compute: never }), stub('fine')]);
    setTimeout(() => gone.abort(), 20);
    const report = await pending;
    expect(performance.now() - started).toBeLessThan(2000);
    expect(valueOf(report, 'hangs')).toEqual({ state: 'unavailable', reason: 'timed_out', detail: 'This took too long to count' });
    expect(valueOf(report, 'open_chair_time')).toEqual({ state: 'unavailable', reason: 'timed_out', detail: "Dentrix didn't answer in time" });
    expect(valueOf(report, 'cost_per_booked')).toEqual({ state: 'unavailable', reason: 'timed_out', detail: "The ad platform didn't answer in time" });
    expect(valueOf(report, 'fine')).toMatchObject({ state: 'ok' });
    const warns = log.lines().filter((l) => l.level === 40);
    expect(warns.map((l) => [l.kpi, l.reason, l.err_class]).sort()).toEqual([
      ['cost_per_booked', 'timed_out', 'AbortError'],
      ['hangs', 'timed_out', 'AbortError'],
      ['open_chair_time', 'timed_out', 'AbortError'],
    ]);
  });

  it("the month window's previous is last month's figure, only when the data covers it", async () => {
    // the stub's figure is the month number of the `now` it is asked at; it records each `now`
    const seen: string[] = [];
    const month = stub('spend', {
      window: 'month',
      compute: async (_d, _r, now) => {
        seen.push(now.toISOString());
        return okValue(Number(localParts(now, PRACTICE_TIME_ZONE).date.slice(5, 7)), 'cents');
      },
    });
    const tue = phx('2026-11-10', '10:00');
    const r = parseReportRange({ range: '7d' }, '2026-11-10')!;
    const previousWhenDataStarts = async (startIso: string | null): Promise<number | null> => {
      const deps = rig();
      if (startIso !== null) convo(deps, startIso);
      const v = valueOf(await kpiReport(deps, r, tue, new AbortController().signal, [month]), 'spend');
      expect(v).toMatchObject({ state: 'ok', value: 11 });
      return v.state === 'ok' ? v.previous : -1;
    };
    // data from September: October is covered, and was asked at its last millisecond, 23:59:59.999 on the 31st in Phoenix
    expect(await previousWhenDataStarts('2026-09-20T16:00:00.000Z')).toBe(10);
    expect(seen).toContain('2026-11-01T06:59:59.999Z');
    // data from the first instant of October still covers it; a millisecond later does not
    expect(await previousWhenDataStarts('2026-10-01T07:00:00.000Z')).toBe(10);
    expect(await previousWhenDataStarts('2026-10-01T07:00:00.001Z')).toBeNull();
    expect(await previousWhenDataStarts('2026-10-20T16:00:00.000Z')).toBeNull();
    // no data at all: nothing covers it
    expect(await previousWhenDataStarts(null)).toBeNull();

    // a month that cannot be counted for last month leaves the figure without a previous, and the response whole
    const failing = stub('spend', {
      window: 'month',
      compute: async (_d, _r, now) => {
        if (localParts(now, PRACTICE_TIME_ZONE).date.startsWith('2026-10')) throw new Error('no platform');
        return okValue(11, 'cents');
      },
    });
    const deps = rig();
    convo(deps, '2026-09-20T16:00:00.000Z');
    expect(valueOf(await kpiReport(deps, r, tue, new AbortController().signal, [failing]), 'spend')).toMatchObject({ state: 'ok', value: 11, previous: null });
  });

  it("a range KPI's previous is the same figure over the previous period, when the data covers it", async () => {
    // the stub's figure is the day of the month the range starts on: 4 for 2026-11-04, 28 for the week before it
    const range = stub('days', {
      compute: async (_d, r) => okValue(Number(r.from.slice(8, 10)), 'count'),
    });
    const refuses = stub('refuses', { compute: async (_d, r) => (r.from === '2026-11-04' ? okValue(1, 'count') : unavailable('no_data', 'Nothing to count in this range')) });
    // every other window has none, whatever the data
    const others = ['last_30', 'now', 'next_5_days', 'latest_report'].map((w) => stub(`w_${w}`, { window: w as KpiDef['window'] }));
    const tue = phx('2026-11-10', '10:00');
    const r = parseReportRange({ range: '7d' }, '2026-11-10')!;
    const run = async (startIso: string | null) => {
      const deps = rig();
      if (startIso !== null) convo(deps, startIso);
      return kpiReport(deps, r, tue, new AbortController().signal, [range, refuses, ...others]);
    };
    // the previous period is 2026-10-28 to 2026-11-03; it starts at 07:00Z on the 28th
    const covered = await run('2026-10-28T07:00:00.000Z');
    expect(valueOf(covered, 'days')).toMatchObject({ state: 'ok', value: 4, previous: 28 });
    // a previous that is itself unavailable is no previous
    expect(valueOf(covered, 'refuses')).toMatchObject({ state: 'ok', value: 1, previous: null });
    for (const w of ['last_30', 'now', 'next_5_days', 'latest_report']) expect(valueOf(covered, `w_${w}`), w).toMatchObject({ state: 'ok', previous: null });
    expect(valueOf(await run('2026-10-28T07:00:00.001Z'), 'days')).toMatchObject({ value: 4, previous: null });
    expect(valueOf(await run(null), 'days')).toMatchObject({ value: 4, previous: null });
  });

  it('the report holds the range, the window words, the demo note and the charts on fixed rows', async () => {
    const deps = rig();
    // the last week (2026-11-07 to 2026-11-13): three the assistant answered, two handed over
    const a1 = convo(deps, '2026-11-07T07:00:00.000Z', 'assistant'); // the first instant of the week
    const a2 = convo(deps, '2026-11-08T16:00:00.000Z', 'assistant');
    convo(deps, '2026-11-09T16:00:00.000Z', 'assistant');
    convo(deps, '2026-11-10T16:00:00.000Z', 'handoff');
    convo(deps, '2026-11-11T16:00:00.000Z', 'handoff');
    // the minute before the week: the week before's one conversation, answered by the assistant
    convo(deps, '2026-11-07T06:59:00.000Z', 'assistant');
    deps.db.prepare('UPDATE conversations SET demo = 1 WHERE id = ?').run(a2);
    // calls: three booked, two voicemails and one urgent in the range; a missed one before it
    const call = (n: number, outcome: string, date: string): void => {
      const when = phx(date, '09:00').toISOString();
      deps.db
        .prepare(
          `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, outcome, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
           VALUES (?, ?, 'inbound', 'ended', 'agent', 'agent', ?, 0, 0, 0, ?, ?, ?)`,
        )
        .run(`call_chart_${n}`, a1, outcome, when, when, when);
    };
    [...Array(3).keys()].forEach((i) => call(i, 'booked', '2026-11-09'));
    call(10, 'voicemail', '2026-11-08');
    call(11, 'voicemail', '2026-11-12');
    call(12, 'urgent_handoff', '2026-11-13');
    call(13, 'missed', '2026-11-01');
    // the funnel: two plans presented in the range, one scheduled
    const plan = (n: number, created: string, status: string): void => {
      deps.db
        .prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, 'open', ?, ?)")
        .run(`plan_chart_${n}`, `pt_chart_${n}`, created, JSON.stringify([{ id: 'ti_1', cdt_code: 'D2740', description: 'Crown', tooth: '8', priority: 'A', fee_cents: 100000, status }]), '2026-11-08T00:00:00.000Z');
    };
    plan(1, '2026-11-08', 'scheduled');
    plan(2, '2026-11-09', 'proposed');

    const defs = [stub('days'), stub('report_day', { window: 'latest_report', compute: async () => okValue(1, 'count', { as_of: '2026-11-12' }) }), stub('report_none', { window: 'latest_report', compute: async () => unavailable('no_report', 'x') })];
    const report = await kpiReport(deps, r7(), NOW, new AbortController().signal, defs);
    expect(report.range).toEqual({ from: '2026-11-07', to: '2026-11-13', days: 7 });
    expect(report.kpis.map((k) => k.window_label)).toEqual(['7 days', "From Thursday's report", 'Latest report']);
    expect(report.kpis[0]).toMatchObject({ key: 'days', group: 'front_desk', label: 'days', how: 'A stub for a test.', window: 'range', source: 'Test', better: null, noun: null });
    expect(report.demo).toEqual({ from: '2026-11-07', to: '2026-11-13', conversations: 1, calls: 0 });

    // 13 weeks of 7 days, the last ending today, whatever the range
    const weeks = report.charts.containment_weekly!;
    expect(weeks).toHaveLength(13);
    expect(weeks[0]).toEqual({ week: '2026-08-15', pct: null });
    expect(weeks.slice(10)).toEqual([
      { week: '2026-10-24', pct: null },
      { week: '2026-10-31', pct: 100 },
      { week: '2026-11-07', pct: 60 },
    ]);
    expect(report.charts.calls_by_outcome).toEqual([
      { outcome: 'booked', count: 3 },
      { outcome: 'voicemail', count: 2 },
      { outcome: 'urgent_handoff', count: 1 },
    ]);
    expect(report.charts.treatment_funnel).toMatchObject({ days: 6, priority: null });
    expect(report.charts.treatment_funnel?.stages.map((s) => [s.key, s.count])).toEqual([
      ['presented', 2],
      ['contacted', 0],
      ['replied', 0],
      ['reason', 0],
      ['scheduled', 1],
      ['completed', 0],
    ]);

    // the registry is the default list: every KPI of it has a view, in its order
    const all = await kpiReport(deps, r7(), NOW, new AbortController().signal);
    expect(all.kpis.map((k) => k.key)).toEqual(KPIS.map((k) => k.key));
  });

  it('a chart that cannot be built is null, and the log names it', async () => {
    const log = captureLogger();
    const deps = rig(log);
    // the funnel reads the plans: without the table it throws, and the other charts are built
    deps.db.exec('ALTER TABLE crm_treatment_plans RENAME TO crm_treatment_plans_gone');
    const report = await kpiReport(deps, r7(), NOW, new AbortController().signal, [stub('fine')]);
    expect(report.charts.treatment_funnel).toBeNull();
    expect(report.charts.containment_weekly).toHaveLength(13);
    expect(report.charts.calls_by_outcome).toEqual([]);
    const warns = log.lines().filter((l) => l.level === 40);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({ kpi: 'chart:treatment_funnel', reason: 'failed', err_class: expect.stringMatching(/Error$/) });
    expect(log.text()).not.toContain('crm_treatment_plans_gone');
  });
});
