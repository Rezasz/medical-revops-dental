import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { SchedulingRules, SchedulingTemplate, Slot } from '../contracts.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { DEFAULT_SCHEDULING_RULES, getSchedulingRules } from '../scheduling/rules.js';

const TODAY = '2026-11-10'; // a Tuesday, 08:30 in Phoenix
const MONDAY = '2026-11-09';

let t: TestApp | undefined;
let mocks: RunningMocks | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  await mocks?.close();
  mocks = undefined;
  setClockForTests(null);
});

async function setup(opts: { dentrix: boolean }) {
  setClockForTests(() => Date.parse(`${TODAY}T08:30:00-07:00`));
  let env = testEnv();
  if (opts.dentrix) {
    mocks = await startMocks({ modules: [dentrixModule] });
    env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  }
  t = await buildTestApp({ env });
  if (opts.dentrix) expect(seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY)).created).toEqual(['pms']);
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

type Method = 'GET' | 'PUT' | 'POST';
function call(method: Method, url: string, cookie: string | null, payload?: unknown): Promise<LightMyRequestResponse> {
  const opts: InjectOptions = { method, url, headers: cookie ? { cookie } : {} };
  if (payload !== undefined) opts.payload = payload as InjectOptions['payload'];
  return t!.app.inject(opts);
}

const SLOT_BODY = { type: 'prophy', from: TODAY, to: '2026-11-16' };
const rulesWith = (minutes: number): SchedulingRules => ({
  ...DEFAULT_SCHEDULING_RULES,
  types: DEFAULT_SCHEDULING_RULES.types.map((r) => (r.type === 'prophy' ? { ...r, minutes, note: 'Private note text' } : r)),
});

describe('scheduling routes', () => {
  it('staff can find slots; only admins read or change rules and the template', async () => {
    const { adminCookie, memberCookie, owner } = await setup({ dentrix: true });
    const routes = [
      ['GET', '/api/scheduling/rules'],
      ['PUT', '/api/scheduling/rules', { rules: DEFAULT_SCHEDULING_RULES }],
      ['GET', '/api/scheduling/template'],
    ] as const;
    for (const [method, url, payload] of routes) {
      expect((await call(method, url, null, payload)).statusCode, `signed out ${method} ${url}`).toBe(401);
      const staff = await call(method, url, memberCookie, payload);
      expect(staff.statusCode, `staff ${method} ${url}`).toBe(403);
      expect(staff.json()).toEqual({ error: 'forbidden' });
    }
    expect((await call('POST', '/api/scheduling/slots', null, SLOT_BODY)).statusCode).toBe(401);

    // A staff member (not an admin) finds slots, through the mock Dentrix.
    const found = await call('POST', '/api/scheduling/slots', memberCookie, SLOT_BODY);
    expect(found.statusCode).toBe(200);
    const { slots } = found.json<{ slots: Slot[] }>();
    expect(slots).toHaveLength(3);
    expect(slots.every((s) => s.block_kind === 'hygiene')).toBe(true);
    expect((await call('POST', '/api/scheduling/slots', owner, SLOT_BODY)).statusCode).toBe(200);

    // Admins read the rules and the template.
    for (const cookie of [adminCookie, owner]) {
      const rules = await call('GET', '/api/scheduling/rules', cookie);
      expect(rules.statusCode).toBe(200);
      expect(rules.json()).toEqual({ rules: DEFAULT_SCHEDULING_RULES });
    }
    const template = await call('GET', '/api/scheduling/template?from=2026-11-09', adminCookie);
    expect(template.statusCode).toBe(200);
    const week = template.json<SchedulingTemplate>();
    expect(week.from).toBe(MONDAY);
    expect(week.to).toBe('2026-11-15');
    expect(week.providers.map((p) => p.kind).sort()).toEqual(['dentist', 'hygienist']);
    // Seven days of the mock's template: five open days of nine blocks, none on the weekend.
    expect(new Set(week.blocks.map((b) => b.date)).size).toBe(5);
    expect(week.blocks.every((b) => b.date >= MONDAY && b.date <= '2026-11-15')).toBe(true);
    expect(week.blocks.some((b) => b.kind === 'emergency_reserve' && b.hold_until === '13:00')).toBe(true);
    // Without `from` it is this week's Monday, the practice's own Monday.
    const dflt = await call('GET', '/api/scheduling/template', adminCookie);
    expect(dflt.json<SchedulingTemplate>().from).toBe(MONDAY);

    // A save changes what is read next; a staff member's does not.
    expect((await call('PUT', '/api/scheduling/rules', adminCookie, { rules: rulesWith(75) })).statusCode).toBe(200);
    expect(getSchedulingRules(t!.db).types.find((r) => r.type === 'prophy')?.minutes).toBe(75);
  });

  it('answers bad requests with 400 and the field names, never the values', async () => {
    const { adminCookie, memberCookie } = await setup({ dentrix: true });
    const secret = 'Zorblax-private';
    const slots = (body: unknown) => call('POST', '/api/scheduling/slots', memberCookie, body);
    for (const body of [
      {},
      { ...SLOT_BODY, type: 'teleport' },
      { ...SLOT_BODY, to: '2026-11-25' }, // more than 14 days
      { ...SLOT_BODY, from: '2026-11-16', to: TODAY },
      { ...SLOT_BODY, from: '2026-13-40' },
      { ...SLOT_BODY, prefer: { days: ['someday'] } },
      { ...SLOT_BODY, prefer: { from: '25:00' } },
      { ...SLOT_BODY, extra: secret },
    ]) {
      const res = await slots(body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.body).not.toContain(secret);
      expect(res.body).not.toContain('teleport');
    }
    const badRules = await call('PUT', '/api/scheduling/rules', adminCookie, { rules: rulesWith(250) });
    expect(badRules.statusCode).toBe(400);
    expect(badRules.body).not.toContain('Private note text');
    expect((await call('PUT', '/api/scheduling/rules', adminCookie, {})).statusCode).toBe(400);
    expect((await call('GET', '/api/scheduling/template?from=soon', adminCookie)).statusCode).toBe(400);
    expect(t!.db.prepare("SELECT COUNT(*) FROM settings WHERE key = 'scheduling_rules'").pluck().get()).toBe(0);
    expect(t!.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'settings.change'").pluck().get()).toBe(0);
  });

  it('without a pms connector the template and the slots answer 503 no_pms', async () => {
    const { adminCookie, memberCookie } = await setup({ dentrix: false });
    const template = await call('GET', '/api/scheduling/template', adminCookie);
    expect([template.statusCode, template.json()]).toEqual([503, { error: 'no_pms' }]);
    const slots = await call('POST', '/api/scheduling/slots', memberCookie, SLOT_BODY);
    expect([slots.statusCode, slots.json()]).toEqual([503, { error: 'no_pms' }]);
    // The rules need no Dentrix.
    expect((await call('GET', '/api/scheduling/rules', adminCookie)).statusCode).toBe(200);
  });

  it('a rules change is audited by its key, never its value', async () => {
    const { adminCookie } = await setup({ dentrix: false });
    const admin = t!.db.prepare("SELECT id FROM agents WHERE role = 'admin'").pluck().get() as number;
    expect((await call('PUT', '/api/scheduling/rules', adminCookie, { rules: rulesWith(75) })).statusCode).toBe(200);
    const rows = t!.db.prepare("SELECT action, actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'settings.change'").all() as {
      action: string;
      actor_kind: string;
      actor_id: number | null;
      detail: string;
    }[];
    expect(rows).toEqual([expect.objectContaining({ action: 'settings.change', actor_kind: 'staff', actor_id: admin, target_kind: null, target_id: null })]);
    expect(JSON.parse(rows[0]!.detail)).toEqual({ key: 'scheduling_rules' });
    // The value, any of its text and its numbers are nowhere in the log.
    const log = JSON.stringify(t!.db.prepare('SELECT * FROM audit_log').all());
    expect(log).not.toContain('Private note text');
    expect(log).not.toContain('Cleaning');
    expect(rows.map((r) => r.detail).join('')).not.toMatch(/minutes|75/);
    // Saving the same rules again changes nothing, so records nothing more.
    expect((await call('PUT', '/api/scheduling/rules', adminCookie, { rules: rulesWith(75) })).statusCode).toBe(200);
    expect(t!.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'settings.change'").pluck().get()).toBe(1);
  });
});
