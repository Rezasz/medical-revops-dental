import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { parseEnv } from '../env.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

const SIM = 'http://localhost:4100/sim';
const MAIL = 'support@example.com';

describe('GET /api/help/config', () => {
  it('any signed-in user reads the config; signed out 401', async () => {
    t = await buildTestApp({ env: testEnv({ SIMULATOR_URL: SIM, SUPPORT_EMAIL: MAIL }) });
    const url = '/api/help/config';
    expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    const staff = seedAgent(t.db);
    const lead = seedAgent(t.db, { role: 'admin' });
    const cookies = [
      authCookie(t.app, t.db, { role: 'admin' }),
      authCookie(t.app, t.db, { role: 'agent', agent_id: staff.id }),
      authCookie(t.app, t.db, { kind: 'staff', role: 'admin', staff_id: lead.id }),
    ];
    for (const cookie of cookies) {
      const res = await t.app.inject({ method: 'GET', url, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ simulator_url: SIM, support_email: MAIL });
    }
  });

  it('simulator_url is null outside fictional mode even when set', async () => {
    // Parsed from a raw env, as main.ts does, so the two keys are what the schema makes of them; then the mode is
    // overridden, since the schema allows only `fictional` today.
    const parsed = parseEnv({
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'pw',
      WA_BUSINESS_NUMBER: '+16025550124',
      SESSION_SECRET: 'x'.repeat(40),
      SETTINGS_KEY: Buffer.alloc(32, 3).toString('base64'),
      PUBLIC_URL: 'https://app.example.test',
      DATA_DIR: '/data',
      SIMULATOR_URL: SIM,
      SUPPORT_EMAIL: MAIL,
    });
    if (!parsed.ok) throw new Error(`env did not parse: ${parsed.problems.join('; ')}`);
    expect(parsed.env.SIMULATOR_URL).toBe(SIM);
    // A later mode the schema refuses today: cast, since the type only knows `fictional`.
    const mode = 'live' as unknown as typeof parsed.env.DATA_MODE;
    t = await buildTestApp({ env: testEnv({ SIMULATOR_URL: parsed.env.SIMULATOR_URL, SUPPORT_EMAIL: parsed.env.SUPPORT_EMAIL, DATA_MODE: mode }) });
    const cookie = authCookie(t.app, t.db, { role: 'admin' });
    const res = await t.app.inject({ method: 'GET', url: '/api/help/config', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    // The support address is not patient data and stays; the simulator is gone.
    expect(res.json()).toEqual({ simulator_url: null, support_email: MAIL });
  });

  it('unset values are null', async () => {
    const cap = captureLogger();
    t = await buildTestApp({ env: testEnv({ SIMULATOR_URL: undefined, SUPPORT_EMAIL: undefined }), log: cap.log });
    const cookie = authCookie(t.app, t.db, { role: 'admin' });
    const res = await t.app.inject({ method: 'GET', url: '/api/help/config', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ simulator_url: null, support_email: null });
    // The log line carries the route, the status and the time, and neither value.
    const line = cap.lines().find((e) => e.route === 'GET /api/help/config');
    expect(line).toMatchObject({ route: 'GET /api/help/config', status: 200 });
    expect(typeof line?.ms).toBe('number');
  });
});
