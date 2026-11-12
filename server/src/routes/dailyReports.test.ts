import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, captureLogger, seedAgent, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { REPORT_KINDS } from '../dailyReports/kinds.js';
import { HUDDLE_SEED } from '../dailyReports/seed.js';
import type { ReportKind } from '../dailyReports/types.js';
import { setClockForTests } from '../lib/clock.js';
import { insertWorkflow, seedWorkflows } from '../workflows/store.js';

// Tuesday 2026-11-10 07:05 practice time (UTC-7, no daylight saving).
const NOW = Date.parse('2026-11-10T14:05:00.000Z');

// An admins kind and one whose build throws, beside the real huddle. The kinds list is the engine's own, so they are added
// to it for this file only (each test file has its own copy of the module).
class BoomError extends Error {
  override name = 'BoomError';
}
const adminsKind: ReportKind = {
  key: 'rep_admins',
  label: 'Admins only',
  audience: 'admins',
  async build() {
    return { body: { n: 1 }, sources: [{ id: 'mirror', label: 'Mirror', ok: true }] };
  },
  named: (_db, b) => b,
  pushLine: () => '1',
};
const boomKind: ReportKind = {
  key: 'rep_boom',
  label: 'Throws',
  audience: 'team',
  async build() {
    throw new BoomError('Zephyrine Quillfeather, +16025550101');
  },
  named: (_db, b) => b,
  pushLine: () => '',
};
beforeAll(() => {
  (REPORT_KINDS as ReportKind[]).push(adminsKind, boomKind);
});
afterAll(() => {
  (REPORT_KINDS as ReportKind[]).splice(REPORT_KINDS.indexOf(adminsKind), 2);
});

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  setClockForTests(null);
});

let ip = 0;
const freshIp = (): string => `10.46.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;

interface Rig {
  t: TestApp;
  cookies: { owner: string; admin: string; staff: string };
  call(method: 'GET' | 'POST', url: string, who?: keyof Rig['cookies']): Promise<{ status: number; body: Record<string, unknown>; raw: string }>;
  rows(key: string): number;
}

async function rig(log?: CapturedLog): Promise<Rig> {
  setClockForTests(() => NOW);
  t = await buildTestApp(log ? { log: log.log } : {});
  const app = t;
  createTeam(app.db, { key: 'front_office', name: 'Front Office' });
  expect(seedWorkflows(app.db, 'atlantic', [HUDDLE_SEED]).written).toEqual(['morning_huddle']);
  const settings = { team_key: null, at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'off' };
  insertWorkflow(app.db, { key: 'rep_admins', name: 'Admins report', description: '', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null }, settings as never, { kind: 'system' });
  insertWorkflow(app.db, { key: 'rep_boom', name: 'Boom', description: '', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null }, { ...settings, team_key: 'front_office' } as never, { kind: 'system' });
  const admin = seedAgent(app.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const staff = seedAgent(app.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  const cookies = {
    owner: authCookie(app.app, app.db, { kind: 'owner' }),
    admin: authCookie(app.app, app.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(app.app, app.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  return {
    t: app,
    cookies,
    async call(method, url, who) {
      const res = await app.app.inject({ method, url, headers: who ? { cookie: cookies[who] } : {}, remoteAddress: freshIp() });
      return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {}, raw: res.body };
    },
    rows: (key) => app.db.prepare('SELECT COUNT(*) FROM report_runs WHERE workflow_key = ?').pluck().get(key) as number,
  };
}

const audits = (r: Rig): { action: string; target_kind: string; target_id: string; detail: string }[] =>
  r.t.db.prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action = 'workflow.run_now' ORDER BY id").all() as never;

describe('the daily reports API', () => {
  it('access by audience; prepare now is admin only and audited', async () => {
    const r = await rig();
    // Prepare the admins report and the huddle once, as an admin.
    expect((await r.call('POST', '/api/daily-reports/rep_admins/run', 'admin')).status).toBe(200);
    expect((await r.call('POST', '/api/daily-reports/morning_huddle/run', 'admin')).status).toBe(200);
    expect(audits(r)).toHaveLength(2);

    const reads = ['/latest', '?day=2026-11-10', '/days'].map((s) => (s.startsWith('?') ? `/api/daily-reports/KEY${s}` : `/api/daily-reports/KEY${s}`));
    const urls = (key: string): string[] => reads.map((u) => u.replace('KEY', key));
    // A team report is read by any signed-in user; signed out is 401.
    for (const url of urls('morning_huddle')) {
      expect((await r.call('GET', url)).status, `signed out ${url}`).toBe(401);
      for (const who of ['staff', 'admin', 'owner'] as const) expect((await r.call('GET', url, who)).status, `${who} ${url}`).toBe(200);
    }
    // An admins report is the admins' (the owner included): 403 to staff on every read, and nothing of it in the body.
    for (const url of urls('rep_admins')) {
      expect((await r.call('GET', url)).status, `signed out ${url}`).toBe(401);
      const refused = await r.call('GET', url, 'staff');
      expect([refused.status, refused.body], url).toEqual([403, { error: 'forbidden' }]);
      for (const who of ['admin', 'owner'] as const) expect((await r.call('GET', url, who)).status, `${who} ${url}`).toBe(200);
    }
    // What a read answers: the report with its names filled, and when the next one is due.
    const latest = (await r.call('GET', '/api/daily-reports/morning_huddle/latest', 'staff')).body;
    expect(latest.report).toMatchObject({ key: 'morning_huddle', name: 'Morning huddle', day: '2026-11-10', team: { key: 'front_office', name: 'Front Office' }, demo_night: false });
    expect(typeof latest.next_at === 'string' || latest.next_at === null).toBe(true);
    expect((await r.call('GET', '/api/daily-reports/morning_huddle/days', 'staff')).body).toEqual({ days: ['2026-11-10'] });
    expect((await r.call('GET', '/api/daily-reports/morning_huddle?day=2026-11-09', 'staff')).body).toEqual({ report: null });
    expect((await r.call('GET', '/api/daily-reports/morning_huddle?day=2026-11-10', 'staff')).body.report).toMatchObject({ day: '2026-11-10' });
    for (const bad of ['', '?day=tomorrow', '?day=2026-02-30', '?day=2026-11-10&x=1']) {
      expect((await r.call('GET', `/api/daily-reports/morning_huddle${bad}`, 'staff')).status, bad).toBe(400);
    }
    // No such report, whoever asks.
    for (const url of ['/api/daily-reports/nope/latest', '/api/daily-reports/nope/days', '/api/daily-reports/nope?day=2026-11-10']) expect((await r.call('GET', url, 'admin')).status, url).toBe(404);

    // Prepare now: admin only. Staff are refused and nothing is written or audited; the owner may.
    const before = [r.rows('morning_huddle'), audits(r).length];
    expect(await r.call('POST', '/api/daily-reports/morning_huddle/run')).toMatchObject({ status: 401 });
    expect(await r.call('POST', '/api/daily-reports/morning_huddle/run', 'staff')).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect([r.rows('morning_huddle'), audits(r).length]).toEqual(before);
    const ran = await r.call('POST', '/api/daily-reports/morning_huddle/run', 'owner');
    expect(ran.status).toBe(200);
    expect(ran.body.report).toMatchObject({ key: 'morning_huddle', day: '2026-11-10' });
    // One row for the day, replaced; one audit row for each press, with the key and nothing else.
    expect(r.rows('morning_huddle')).toBe(1);
    const entries = audits(r);
    expect(entries).toHaveLength(3);
    expect(entries[2]).toMatchObject({ action: 'workflow.run_now', target_kind: 'workflow', target_id: 'morning_huddle' });
    expect(JSON.parse(entries[2]?.detail ?? '{}')).toEqual({ key: 'morning_huddle' });
  });

  it('prepare now: an unknown or archived workflow is 404, an off one 409 state, and a build that throws 502 with its class only', async () => {
    const r = await rig();
    expect((await r.call('POST', '/api/daily-reports/nope/run', 'admin')).status).toBe(404);
    // Off: nothing runs, even on demand.
    r.t.db.prepare("UPDATE workflows SET status = 'off' WHERE key = 'morning_huddle'").run();
    const off = await r.call('POST', '/api/daily-reports/morning_huddle/run', 'admin');
    expect([off.status, off.body]).toEqual([409, { error: 'state' }]);
    r.t.db.prepare("UPDATE workflows SET status = 'archived' WHERE key = 'morning_huddle'").run();
    expect((await r.call('POST', '/api/daily-reports/morning_huddle/run', 'admin')).status).toBe(404);
    expect((await r.call('GET', '/api/daily-reports/morning_huddle/latest', 'admin')).status).toBe(404);
    expect([r.rows('morning_huddle'), audits(r)]).toEqual([0, []]);
    // A build that throws: 502, the error class and nothing else, no row and no audit entry.
    const boom = await r.call('POST', '/api/daily-reports/rep_boom/run', 'admin');
    expect([boom.status, boom.body]).toEqual([502, { error: 'report_failed', message: 'BoomError' }]);
    expect(boom.raw).not.toMatch(/Quillfeather|555/);
    expect([r.rows('rep_boom'), audits(r)]).toEqual([0, []]);
  });

  it('no patient detail reaches the logs', async () => {
    const log = captureLogger();
    const r = await rig(log);
    addCrmPatient(r.t.db, { id: 'p_log1', first_name: 'Zephyrine', phone: '+16025550101', email: 'zephyrine@example.com' });
    r.t.db
      .prepare(
        `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
         VALUES ('a_log1', 'p_log1', 'prov_x', '2026-11-10', '08:00', '09:00', 'prophy', '[]', 'scheduled', 'staff', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
      )
      .run();
    const ran = await r.call('POST', '/api/daily-reports/morning_huddle/run', 'admin');
    expect(ran.status).toBe(200);
    // The read adds the name; the logs never carry it.
    expect(JSON.stringify((await r.call('GET', '/api/daily-reports/morning_huddle/latest', 'staff')).body)).toContain('Zephyrine');
    expect((await r.call('POST', '/api/daily-reports/rep_boom/run', 'admin')).status).toBe(502);
    expect(log.lines().some((l) => l.workflow === 'morning_huddle' && l.day === '2026-11-10')).toBe(true);
    expect(log.lines().some((l) => l.workflow === 'rep_boom' && l.err_class === 'BoomError')).toBe(true);
    const text = log.text();
    for (const secret of ['Zephyrine', 'Testperson', '5550101', 'zephyrine@example.com']) expect(text, secret).not.toContain(secret);
  });

  it("saving the huddle's settings: an unknown team_key is 400 on team_key and nothing is written; an unknown field is refused", async () => {
    const r = await rig();
    const put = async (settings: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await r.t.app.inject({ method: 'PUT', url: '/api/workflows/morning_huddle', headers: { cookie: r.cookies.admin }, payload: { settings }, remoteAddress: freshIp() });
      return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
    };
    const stored = (): unknown => r.t.db.prepare('SELECT v.settings FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version WHERE w.key = ?').pluck().get('morning_huddle');
    const before = stored();
    const good = { team_key: 'front_office', at: '07:30', days: ['mon', 'wed'], push: 'off' };
    const bad = await put({ ...good, team_key: 'no_such_team' });
    expect([bad.status, bad.body]).toEqual([400, { error: 'invalid_settings', issues: [{ path: 'team_key', code: 'unknown_team' }] }]);
    expect(stored()).toEqual(before);
    expect((await put({ ...good, horizon_hours: 48 })).status).toBe(400);
    expect(stored()).toEqual(before);
    expect((await put(good)).status).toBe(200);
    expect(JSON.parse(stored() as string)).toEqual(good);
  });
});
