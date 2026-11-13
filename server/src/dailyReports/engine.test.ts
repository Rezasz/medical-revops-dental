import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, seedAgent, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { PushMessage, PushRecipient } from '../contracts.js';
import { createTeam, setTeamMembers } from '../conversations/teams.js';
import { realNowMs } from '../lib/clock.js';
import { getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { createScheduler } from '../workflows/scheduler.js';
import { getWorkflow, insertWorkflow } from '../workflows/store.js';
import type { TickBudget } from '../workflows/types.js';
import { createReportEngine, prepareReport, reportSettingsFor } from './engine.js';
import { getRun, listDays } from './store.js';
import type { ReportKind } from './types.js';

// Tuesday 2026-11-10 06:59 practice time (UTC-7, no daylight saving); the huddle is at 07:00.
const T_0659 = '2026-11-10T13:59:00.000Z';
const phxUtc = (date: string, time: string): string => `${date}T${String(Number(time.slice(0, 2)) + 7).padStart(2, '0')}:${time.slice(3)}:00.000Z`;

let restore: (() => void) | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let cap: CapturedLog;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  restore?.();
  restore = undefined;
});

const move = (date: string, time: string): void => {
  restore = freezeClock(phxUtc(date, time));
};

// A scripted kind: its body holds ids and counts, and what each build does is the test's.
interface Body {
  n: number;
  patient_id: string;
  name: string | null;
}
interface Fake extends ReportKind<Body> {
  builds: number;
  script: (n: number, signal: AbortSignal) => Promise<void>;
}
function fake(key: string, over: Partial<Pick<ReportKind, 'audience' | 'evening'>> = {}): Fake {
  const kind: Fake = {
    key,
    label: `Kind ${key}`,
    audience: 'team',
    ...over,
    builds: 0,
    script: async () => {},
    async build(_deps, _now, signal) {
      kind.builds += 1;
      await kind.script(kind.builds, signal);
      return { body: { n: kind.builds, patient_id: 'p_x1', name: null }, sources: [{ id: 'mirror', label: 'Mirror', ok: true }] };
    },
    named: (_db, b) => ({ ...b, name: 'Looked Up' }),
    pushLine: (b) => `${b.n} things · 2h 10m open`,
  };
  return kind;
}

interface Rig {
  deps: TestDeps;
  scheduler: ReturnType<typeof createScheduler>;
  sent: { to: PushRecipient; msg: PushMessage }[];
  /** the staff: two active members of Front Office, an inactive one, and one outside it */
  staff: { a: number; b: number; inactive: number; outside: number };
  rows(key: string): { day: string; pushes: number }[];
}

function rig(kinds: ReportKind[], workflows: { key: string; settings: Record<string, unknown>; name?: string; status?: 'on' | 'off' }[], reached: (to: PushRecipient) => number = () => 1): Rig {
  cap = captureLogger();
  made = makeDeps({ log: cap.log });
  const { deps } = made;
  const sent: Rig['sent'] = [];
  deps.notifier = {
    sent,
    async notify(to, msg) {
      sent.push({ to, msg });
      return reached(to);
    },
  } as TestDeps['notifier'];
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  createTeam(deps.db, { key: 'billing', name: 'Billing' });
  const a = seedAgent(deps.db, { first_name: 'Anse', last_name: 'Tolliver' });
  const b = seedAgent(deps.db, { first_name: 'Bree', last_name: 'Quill' });
  const inactive = seedAgent(deps.db, { first_name: 'Cato', last_name: 'Wren', active: false });
  const outside = seedAgent(deps.db, { first_name: 'Dov', last_name: 'Marsh' });
  const team = deps.db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get() as number;
  setTeamMembers(deps.db, team, [{ staff_id: a.id }, { staff_id: b.id }, { staff_id: inactive.id }]);
  const billing = deps.db.prepare("SELECT id FROM teams WHERE key = 'billing'").pluck().get() as number;
  setTeamMembers(deps.db, billing, [{ staff_id: outside.id }]);
  for (const w of workflows) {
    insertWorkflow(deps.db, { key: w.key, name: w.name ?? `Name of ${w.key}`, description: '', pattern: 'report', kind: null, status: w.status ?? 'on', seeded: false, banner: null }, w.settings as never, { kind: 'system' });
  }
  const scheduler = createScheduler(deps, { engines: [createReportEngine(kinds)] });
  return { deps, scheduler, sent, staff: { a: a.id, b: b.id, inactive: inactive.id, outside: outside.id }, rows: (key) => deps.db.prepare('SELECT day, pushes FROM report_runs WHERE workflow_key = ? ORDER BY day').all(key) as never };
}

const SETTINGS = { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'off' };

describe('the report engine', () => {
  it('07:00 on an open weekday prepares one report; Saturday and a holiday none; a three-day jump one', async () => {
    move('2026-11-10', '06:59');
    const kind = fake('rep_a');
    // `rep_sat` may run on Saturday, which the practice does not open; `rep_open` is the same kind of workflow on a practice that does.
    const r = rig([kind, fake('rep_sat'), fake('rep_wed')], [{ key: 'rep_a', settings: SETTINGS }]);
    await r.scheduler.tick();
    expect(r.rows('rep_a')).toEqual([]); // 06:59: not yet

    move('2026-11-10', '07:00');
    await r.scheduler.tick();
    expect(r.rows('rep_a')).toEqual([{ day: '2026-11-10', pushes: 0 }]);
    await r.scheduler.tick();
    expect(kind.builds).toBe(1); // the same day: once

    // Friday, three days on: one report, and nothing for Wednesday and Thursday.
    move('2026-11-13', '07:00');
    await r.scheduler.tick();
    expect(r.rows('rep_a').map((x) => x.day)).toEqual(['2026-11-10', '2026-11-13']);
    expect(kind.builds).toBe(2);
    await r.scheduler.tick();
    expect(kind.builds).toBe(2);
  });

  it('a Saturday outside the days, a Saturday the practice is closed, and a holiday prepare nothing', async () => {
    move('2026-11-13', '06:00');
    const days = fake('rep_days');
    const sat = fake('rep_sat');
    const r = rig([days, sat], [
      { key: 'rep_days', settings: SETTINGS },
      { key: 'rep_sat', settings: { ...SETTINGS, days: ['fri', 'sat'] } },
    ]);
    const profile = getPracticeProfile(r.deps.db);
    // The practice opens on Saturday mornings here, and takes Wednesday 18 November off.
    savePracticeProfile(r.deps.db, { ...profile, hours: { ...profile.hours, sat: { open: '08:00', close: '12:00' } }, holidays: ['2026-11-18'] });
    const tickOn = async (date: string): Promise<void> => {
      move(date, '07:00');
      await r.scheduler.tick();
    };
    // An open Saturday: the workflow whose days name it runs; the one whose days stop at Friday does not (the days decide).
    await tickOn('2026-11-14');
    expect([days.builds, sat.builds]).toEqual([0, 1]);
    // The practice closed on Saturday: the days name it, the practice does not open, nothing runs.
    const closed = getPracticeProfile(r.deps.db);
    savePracticeProfile(r.deps.db, { ...closed, hours: { ...closed.hours, sat: null } });
    await tickOn('2026-11-21');
    expect([days.builds, sat.builds]).toEqual([0, 1]);
    // A holiday inside the days: skipped, and the next day runs once.
    await tickOn('2026-11-18');
    expect(days.builds).toBe(0);
    expect(r.rows('rep_days')).toEqual([]);
    await tickOn('2026-11-19');
    expect(days.builds).toBe(1);
    expect(r.rows('rep_days')).toEqual([{ day: '2026-11-19', pushes: 0 }]);
  });

  it('push reaches the team\'s active members with counts only, and nothing when off', async () => {
    move('2026-11-10', '07:00');
    const reached = new Map<number, number>();
    const r = rig([fake('rep_on'), fake('rep_off'), fake('rep_admins', { audience: 'admins' })], [
      { key: 'rep_on', settings: { ...SETTINGS, push: 'on' }, name: 'The huddle' },
      { key: 'rep_off', settings: SETTINGS },
      { key: 'rep_admins', settings: { team_key: null, at: '07:00', days: ['tue'], push: 'on' } },
    ], (to) => (to.role === 'agent' ? (reached.get(to.agent_id) ?? 0) : 3));
    reached.set(r.staff.a, 2);
    reached.set(r.staff.b, 0);
    await r.scheduler.tick();
    const onTeam = r.sent.filter((s) => s.msg.tag === 'report:rep_on');
    // Each active member of Front Office once; not the inactive one, not Billing's.
    expect(onTeam.map((s) => s.to)).toEqual([
      { role: 'agent', agent_id: r.staff.a },
      { role: 'agent', agent_id: r.staff.b },
    ]);
    expect(onTeam[0]?.msg).toEqual({ title: 'The huddle', body: '1 things · 2h 10m open', url: '/today', tag: 'report:rep_on' });
    // The body comes from the stored ids and counts, never the body with names filled.
    expect(JSON.stringify(r.sent.map((s) => s.msg))).not.toContain('Looked Up');
    // An admins report goes to the owner's devices once.
    expect(r.sent.filter((s) => s.msg.tag === 'report:rep_admins').map((s) => s.to)).toEqual([{ role: 'admin' }]);
    // `pushes` is the devices reached: 2 + 0, and 3 for the admins' one call. With push off, none are sent and it counts 0.
    expect(Object.fromEntries(['rep_on', 'rep_off', 'rep_admins'].map((k) => [k, r.rows(k)[0]?.pushes]))).toEqual({ rep_on: 2, rep_off: 0, rep_admins: 3 });
    expect(r.sent.some((s) => s.msg.tag === 'report:rep_off')).toBe(false);
    expect(r.sent).toHaveLength(3);
  });

  it('a failed build is tried again the same day', async () => {
    move('2026-11-10', '07:00');
    class BoomError extends Error {
      override name = 'BoomError';
    }
    const kind = fake('rep_a');
    kind.script = async (n) => {
      if (n === 1) throw new BoomError('Nadia Orvel, 602 555 0142');
    };
    const r = rig([kind], [{ key: 'rep_a', settings: { ...SETTINGS, push: 'on' } }]);
    await r.scheduler.tick();
    // Nothing recorded, nothing pushed, and the day is not left claimed.
    expect(r.rows('rep_a')).toEqual([]);
    expect(r.sent).toEqual([]);
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM workflow_daily WHERE key = 'rep:rep_a'").pluck().get()).toBe(0);
    // The log has the key and the error class, never the message.
    expect(cap.lines().filter((l) => l.workflow === 'rep_a' && l.err_class === 'BoomError')).toHaveLength(1);
    expect(cap.text()).not.toContain('Orvel');
    expect(cap.text()).not.toMatch(/555[\s.-]?0142/);

    move('2026-11-10', '07:05');
    await r.scheduler.tick();
    expect(kind.builds).toBe(2);
    expect(r.rows('rep_a')).toEqual([{ day: '2026-11-10', pushes: 2 }]);
    // Done for the day now.
    await r.scheduler.tick();
    expect(kind.builds).toBe(2);
  });

  it('a push that fails after the row is stored leaves the day claimed: the next tick prepares and pushes nothing', async () => {
    move('2026-11-10', '07:00');
    class PushDownError extends Error {
      override name = 'PushDownError';
    }
    const kind = fake('rep_a');
    let calls = 0;
    const r = rig([kind], [{ key: 'rep_a', settings: { ...SETTINGS, push: 'on' } }], () => {
      calls += 1;
      throw new PushDownError('Nadia Orvel, 602 555 0142');
    });
    await r.scheduler.tick();
    // The row is stored and the day stays claimed; the failure is logged by class, never by message.
    expect(r.rows('rep_a')).toEqual([{ day: '2026-11-10', pushes: 0 }]);
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM workflow_daily WHERE key = 'rep:rep_a'").pluck().get()).toBe(1);
    expect(cap.lines().filter((l) => l.workflow === 'rep_a' && l.err_class === 'PushDownError')).toHaveLength(1);
    expect(cap.text()).not.toContain('Orvel');
    expect(cap.text()).not.toMatch(/555[\s.-]?0142/);
    expect(calls).toBe(1);

    move('2026-11-10', '07:05');
    await r.scheduler.tick();
    expect(kind.builds).toBe(1);
    expect(calls).toBe(1);
    expect(r.rows('rep_a')).toEqual([{ day: '2026-11-10', pushes: 0 }]);
  });

  it("a build that outlasts the tick's deadline is aborted and counts as a failed build", async () => {
    move('2026-11-10', '07:00');
    const kind = fake('rep_slow');
    let seen: AbortSignal | undefined;
    // This build ignores its signal altogether: the tick must still stop waiting for it.
    kind.script = (_n, signal) => {
      seen = signal;
      return new Promise<void>(() => {});
    };
    const r = rig([kind], [{ key: 'rep_slow', settings: SETTINGS }]);
    const wf = getWorkflow(r.deps.db, 'rep_slow');
    if (!wf) throw new Error('no workflow');
    const budget: TickBudget = { sends: 0, perWorkflow: 0, deadlineMs: realNowMs() + 80 };
    const started = performance.now();
    await createReportEngine([kind]).tick(r.deps, wf as never, new Date(phxUtc('2026-11-10', '07:00')), budget, new AbortController().signal);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(seen?.aborted).toBe(true);
    expect(r.rows('rep_slow')).toEqual([]);
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM workflow_daily WHERE key = 'rep:rep_slow'").pluck().get()).toBe(0);
    expect(cap.lines().filter((l) => l.workflow === 'rep_slow' && typeof l.err_class === 'string')).toHaveLength(1);
    // A budget already spent starts nothing, and takes no claim.
    await createReportEngine([kind]).tick(r.deps, wf as never, new Date(phxUtc('2026-11-10', '07:00')), { ...budget, deadlineMs: realNowMs() - 1 }, new AbortController().signal);
    expect(kind.builds).toBe(1);
  });

  it('settings are checked by the kind: an unknown team or a bad time prepares nothing and claims nothing', async () => {
    move('2026-11-10', '07:00');
    const kinds = ['rep_gone', 'rep_time', 'rep_ok', 'rep_off'].map((k) => fake(k));
    // The routes refuse these two; a stored value from before (a team removed since) is met at the tick.
    const r = rig(kinds, [
      { key: 'rep_gone', settings: { ...SETTINGS, team_key: 'gone' } },
      { key: 'rep_time', settings: { ...SETTINGS, at: '07:07' } },
      { key: 'rep_ok', settings: SETTINGS },
      // No kind has this key: it is left alone.
      { key: 'rep_none', settings: SETTINGS },
      { key: 'rep_off', settings: SETTINGS, status: 'off' },
    ]);
    await r.scheduler.tick();
    expect(Object.fromEntries(kinds.map((k) => [k.key, k.builds]))).toEqual({ rep_gone: 0, rep_time: 0, rep_ok: 1, rep_off: 0 });
    expect(r.deps.db.prepare("SELECT key FROM workflow_daily ORDER BY key").pluck().all()).toEqual(['rep:rep_ok']);
    const classes = (key: string): unknown[] => cap.lines().filter((l) => l.workflow === key).map((l) => l.err_class);
    expect([classes('rep_gone'), classes('rep_time'), classes('rep_none')]).toEqual([['unknown_team'], ['invalid_settings'], ['unknown_kind']]);
  });

  it("the list card's figures are the schedule, when it was last prepared and the kind's own numbers", async () => {
    move('2026-11-10', '06:00');
    const kind = { ...fake('rep_a'), figures: (b: Body) => [{ value: String(b.n), label: 'things' }] } as ReportKind<Body>;
    const r = rig([kind as ReportKind], [{ key: 'rep_a', settings: SETTINGS }]);
    const engine = createReportEngine([kind as ReportKind]);
    const wf = getWorkflow(r.deps.db, 'rep_a') as never;
    expect(engine.figures?.(r.deps.db, wf, new Date(phxUtc('2026-11-10', '06:00')))).toEqual([
      { value: '07:00 · Mon–Fri', label: 'schedule' },
      { value: 'not yet', label: 'last prepared' },
    ]);
    move('2026-11-10', '07:00');
    await r.scheduler.tick();
    expect(engine.figures?.(r.deps.db, wf, new Date(phxUtc('2026-11-10', '07:30')))).toEqual([
      { value: '07:00 · Mon–Fri', label: 'schedule' },
      { value: 'Tue 07:00', label: 'last prepared' },
      { value: '1', label: 'things' },
    ]);
  });

  it("prepare now replaces the day's row and keeps the pushes already counted; a failure writes nothing", async () => {
    move('2026-11-10', '07:00');
    const kind = fake('rep_a');
    const r = rig([kind], [{ key: 'rep_a', settings: { ...SETTINGS, push: 'on' } }]);
    await r.scheduler.tick();
    expect(r.rows('rep_a')).toEqual([{ day: '2026-11-10', pushes: 2 }]);
    const report = await prepareReport(r.deps, 'rep_a', new Date(phxUtc('2026-11-10', '07:00')), new AbortController().signal, [kind]);
    expect(report).toMatchObject({ key: 'rep_a', name: 'Name of rep_a', day: '2026-11-10', team: { key: 'front_office', name: 'Front Office' }, demo_night: false, body: { n: 2, name: 'Looked Up' } });
    expect(getRun(r.deps.db, 'rep_a', '2026-11-10')).toMatchObject({ body: { n: 2, name: null }, pushes: 2 });
    expect(listDays(r.deps.db, 'rep_a')).toEqual(['2026-11-10']);
    kind.script = async () => {
      throw new Error('down');
    };
    await expect(prepareReport(r.deps, 'rep_a', new Date(phxUtc('2026-11-10', '07:00')), new AbortController().signal, [kind])).rejects.toThrow('down');
    expect(getRun(r.deps.db, 'rep_a', '2026-11-10')).toMatchObject({ body: { n: 2 } });
    await expect(prepareReport(r.deps, 'no_such', new Date(phxUtc('2026-11-10', '07:00')), new AbortController().signal, [kind])).rejects.toThrow();
  });

  it('a report prepared while a night is played carries the night flag, and one prepared after it does not', async () => {
    move('2026-11-10', '07:00');
    const kind = fake('rep_a');
    const r = rig([kind], [{ key: 'rep_a', settings: SETTINGS }]);
    const at = new Date(phxUtc('2026-11-10', '07:00'));
    // The row Play the night writes into the settings while it runs.
    const night = { id: 'night_abcdefgh', state: 'running', from: '2026-11-10T00:00:00.000Z', to: '2026-11-10T14:00:00.000Z', at: '2026-11-10T13:45:00.000Z', started_at: '2026-11-10T12:00:00.000Z', finished_at: null, error: null, counts: { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 }, pips: [] };
    r.deps.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_night', ?)").run(JSON.stringify(night));
    const during = await prepareReport(r.deps, 'rep_a', at, new AbortController().signal, [kind]);
    expect(during.demo_night).toBe(true);
    expect(getRun(r.deps.db, 'rep_a', '2026-11-10')).toMatchObject({ demo_night: true });
    // The night is over: preparing again replaces the row, and it is no longer flagged.
    r.deps.db.prepare("UPDATE settings SET value = ? WHERE key = 'demo_night'").run(JSON.stringify({ ...night, state: 'done', finished_at: '2026-11-10T14:00:00.000Z' }));
    const after = await prepareReport(r.deps, 'rep_a', at, new AbortController().signal, [kind]);
    expect(after.demo_night).toBe(false);
  });
});

describe("a report workflow's settings, by its kind", () => {
  let tmpRig: Rig;
  beforeEach(() => {
    restore = freezeClock(T_0659);
    tmpRig = rig([fake('rep_a')], [{ key: 'rep_a', settings: SETTINGS }]);
  });
  const schema = (kind: ReportKind) => reportSettingsFor(kind, tmpRig.deps.db);
  const ok = (kind: ReportKind, s: unknown): boolean => schema(kind).safeParse(s).success;

  it('a team kind: an existing team, quarter hours 05:00 to 09:00, days with no repeats, push on or off', () => {
    const k = fake('rep_a');
    expect(ok(k, SETTINGS)).toBe(true);
    expect(ok(k, { ...SETTINGS, team_key: 'nobody' })).toBe(false);
    expect(ok(k, { ...SETTINGS, team_key: null })).toBe(false);
    const times = ['05:00', '07:15', '08:45', '09:00'];
    for (const at of times) expect(ok(k, { ...SETTINGS, at }), at).toBe(true);
    for (const at of ['04:45', '05:05', '09:15', '12:00', '19:00', '23:45', '7:00', '24:00']) expect(ok(k, { ...SETTINGS, at }), at).toBe(false);
    expect(ok(k, { ...SETTINGS, days: [] })).toBe(false);
    expect(ok(k, { ...SETTINGS, days: ['mon', 'mon'] })).toBe(false);
    expect(ok(k, { ...SETTINGS, days: ['sun'] })).toBe(false);
    expect(ok(k, { ...SETTINGS, days: ['sat', 'mon'] })).toBe(true);
    expect(ok(k, { ...SETTINGS, push: 'yes' })).toBe(false);
    expect(ok(k, { ...SETTINGS, extra: 1 })).toBe(false);
    expect(ok(k, { team_key: 'front_office', at: '07:00', days: ['mon'] })).toBe(false);
  });

  it('an evening kind adds 19:00 to 23:45; an admins kind has team_key null exactly', () => {
    const evening = fake('rep_e', { evening: true });
    for (const at of ['19:00', '21:30', '23:45', '07:00']) expect(ok(evening, { ...SETTINGS, at }), at).toBe(true);
    for (const at of ['18:45', '23:50', '00:00']) expect(ok(evening, { ...SETTINGS, at }), at).toBe(false);
    const admins = fake('rep_ad', { audience: 'admins' });
    expect(ok(admins, { ...SETTINGS, team_key: null })).toBe(true);
    expect(ok(admins, SETTINGS)).toBe(false);
    expect(ok(admins, { ...SETTINGS, team_key: '' })).toBe(false);
    const { team_key: _omitted, ...bare } = SETTINGS;
    expect(ok(admins, bare)).toBe(false);
  });

  it('settingsFor is the kind\'s schema, null for a key with no kind; `settings` is the loosest shape, for the tick', () => {
    const engine = createReportEngine([fake('rep_a')]);
    expect(engine.settingsFor?.('rep_a', tmpRig.deps.db)).not.toBeNull();
    expect(engine.settingsFor?.('rep_b', tmpRig.deps.db)).toBeNull();
    expect(engine.settings.safeParse(SETTINGS).success).toBe(true);
    expect(engine.settings.safeParse({ ...SETTINGS, team_key: null }).success).toBe(true);
    expect(engine.settings.safeParse({ ...SETTINGS, team_key: 'a team that does not exist' }).success).toBe(true);
    expect(engine.settings.safeParse({ ...SETTINGS, at: 'seven' }).success).toBe(false);
    expect(engine.settings.safeParse({ ...SETTINGS, days: [] }).success).toBe(false);
  });
});
