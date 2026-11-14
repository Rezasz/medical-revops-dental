import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type TestApp } from '../../test/helpers.js';
import { getAssistantSettings, saveAssistantSettings } from '../assistant/settings.js';
import type { SetupChecklist } from '../contracts.js';
import { createIntegration, setEnabled } from '../integrations/store.js';

let t: TestApp | undefined;
let unfreeze: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  unfreeze?.();
  unfreeze = undefined;
});

async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  unfreeze = freezeClock('2026-11-10T17:00:00.000Z');
  t = await buildTestApp(overrides);
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

const get = (cookie: string | undefined) => t!.app.inject({ method: 'GET', url: '/api/setup/checklist', headers: cookie ? { cookie } : {} });

describe('the setup checklist route', () => {
  it('admins and the owner read it; staff 403; signed out 401', async () => {
    const { owner, adminCookie, memberCookie } = await setup();

    for (const cookie of [owner, adminCookie]) {
      const res = await get(cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json() as SetupChecklist;
      expect(body.steps).toHaveLength(6);
      expect(body.total).toBe(20);
      expect(body.next).toMatchObject({ id: 'webchat' });
    }
    const staff = await get(memberCookie);
    expect(staff.statusCode).toBe(403);
    expect(staff.json()).toEqual({ error: 'forbidden' });
    const out = await get(undefined);
    expect(out.statusCode).toBe(401);
    expect(out.json()).toEqual({ error: 'unauthorized' });
  });

  it('the body carries no setting values', async () => {
    const logs = captureLogger();
    const { owner } = await setup({ log: logs.log });
    const settings = getAssistantSettings(t!.db);
    saveAssistantSettings(t!.db, { ...settings, name: 'Quillfeather virtual assistant', job: 'Zephyr job line.', human_name: 'Zephyrine' });
    // What an admin typed as an integration's name is not a provider's label.
    const sms = createIntegration(t!.db, {
      kind: 'channel',
      provider: 'mock_sms',
      role: 'sms',
      name: 'Wisteria texting line',
      config: { base_url: 'http://127.0.0.1:9', from_number: '+16025550177' },
    });
    setEnabled(t!.db, sms.id, true);
    t!.deps.channels.reload();

    const res = await get(owner);
    expect(res.statusCode).toBe(200);
    const text = res.body;
    expect((res.json() as SetupChecklist).steps.flatMap((s) => s.items).find((i) => i.id === 'sms')).toMatchObject({ done: true, detail: 'Mock SMS' });
    for (const value of ['Quillfeather', 'Zephyr', 'Wisteria', '5550177', '127.0.0.1']) {
      expect(text, value).not.toContain(value);
      expect(logs.text(), value).not.toContain(value);
    }

    const own = logs.lines().filter((l) => l.route === 'GET /api/setup/checklist');
    expect(own).toHaveLength(1);
    const { reqId: _reqId, level: _level, time: _time, pid: _pid, hostname: _hostname, msg: _msg, ...fields } = own[0]!;
    expect(Object.keys(fields).sort()).toEqual(['ms', 'route', 'status']);
    expect(fields.status).toBe(200);
  });
});
