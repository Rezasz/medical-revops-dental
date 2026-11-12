import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, testEnv, type TestApp } from '../../test/helpers.js';
import type { ConnectorStatus, IntegrationView } from '../contracts.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { connectorAllowHosts, type ConnectorRegistry } from './registry.js';
import { seedConnectorsFromEnv } from './seed.js';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

/** The real app over a fresh database whose env points at the in-process mocks (allowlisted by SEED_CONNECTORS=mocks). */
async function setup(log = captureLogger()): Promise<{ t: TestApp; mocks: RunningMocks; admin: string; cap: typeof log }> {
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env, log: log.log });
  cleanups.push(() => t.cleanup());
  return { t, mocks, admin: authCookie(t.app, t.db, { role: 'admin' }), cap: log };
}

const pmsStatus = (registry: ConnectorRegistry): ConnectorStatus | undefined => registry.status().find((s) => s.role === 'pms');

async function practiceName(registry: ConnectorRegistry): Promise<string> {
  const pms = registry.forRole('pms');
  if (!pms) return 'no client';
  const res = await pms.call('get_practice', {});
  return res.ok ? res.value.practice.name : res.code;
}

describe('the connector registry', () => {
  it('MOCKS_URL joins the allowlist only when SEED_CONNECTORS=mocks', () => {
    const mocksUrl = 'http://Mocks.Internal:4100';
    const listed = ['10.0.0.5:443'];
    expect(connectorAllowHosts(testEnv({ CONNECTOR_HOST_ALLOWLIST: listed, MOCKS_URL: mocksUrl }))).toEqual(['10.0.0.5:443']);
    expect(connectorAllowHosts(testEnv({ CONNECTOR_HOST_ALLOWLIST: listed, MOCKS_URL: mocksUrl, SEED_CONNECTORS: 'none' }))).toEqual(['10.0.0.5:443']);
    expect(connectorAllowHosts(testEnv({ CONNECTOR_HOST_ALLOWLIST: listed, MOCKS_URL: mocksUrl, SEED_CONNECTORS: 'mocks' }))).toEqual([
      '10.0.0.5:443',
      'mocks.internal:4100',
    ]);
    // The port defaults by scheme, as the safe fetch compares it.
    expect(connectorAllowHosts(testEnv({ MOCKS_URL: 'https://mocks.example.com', SEED_CONNECTORS: 'mocks' }))).toEqual(['mocks.example.com:443']);
    expect(connectorAllowHosts(testEnv())).toEqual([]);
  });

  it('no enabled connector gives null, and a change applies without a restart', async () => {
    const { t, mocks, admin } = await setup();
    const registry = t.deps.connectors;
    // Nothing yet.
    expect(registry.forRole('pms')).toBeNull();
    expect(registry.status().filter((s) => s.role === 'pms')).toEqual([
      { role: 'pms', label: 'Practice management', integration_id: null, name: null, state: 'missing', last_tested_at: null, last_error_class: null, last_test_summary: null },
    ]);

    // Seeded, enabled, never tested.
    seedConnectorsFromEnv(t.db, t.deps.env, parseSettingsKey(t.deps.env.SETTINGS_KEY));
    registry.reload();
    expect(pmsStatus(registry)).toMatchObject({ state: 'untested', name: 'Dentrix (mock)' });
    expect(await practiceName(registry)).toBe('Atlantic Dental');
    const id = pmsStatus(registry)!.integration_id!;
    const url = (path: string) => `/api/integrations/${id}${path}`;

    // Every change below goes through the admin routes, which reload the registry; nothing restarts.
    expect((await t.app.inject({ method: 'POST', url: url('/disable'), headers: { cookie: admin } })).statusCode).toBe(200);
    expect(registry.forRole('pms')).toBeNull();
    expect(pmsStatus(registry)).toMatchObject({ state: 'disabled', integration_id: id });

    expect((await t.app.inject({ method: 'POST', url: url('/enable'), headers: { cookie: admin } })).statusCode).toBe(200);
    expect(await practiceName(registry)).toBe('Atlantic Dental');

    const wrong = `Bearer ${randomBytes(24).toString('hex')}`;
    const put = await t.app.inject({ method: 'PUT', url: url('/secrets/auth_header'), headers: { cookie: admin }, payload: { value: wrong } });
    expect(put.statusCode).toBe(204);
    expect(await practiceName(registry)).toBe('unavailable');

    const right = await t.app.inject({
      method: 'PUT',
      url: url('/secrets/auth_header'),
      headers: { cookie: admin },
      payload: { value: `Bearer ${mocks.token('dentrix')}` },
    });
    expect(right.statusCode).toBe(204);
    expect(await practiceName(registry)).toBe('Atlantic Dental');

    // A config change too: the URL now points at a path the mocks do not serve.
    const moved = await t.app.inject({ method: 'PATCH', url: url(''), headers: { cookie: admin }, payload: { config: { url: `${mocks.url}/mcp/elsewhere` } } });
    expect(moved.statusCode).toBe(200);
    expect(moved.json<IntegrationView>().status).toBe('untested');
    expect(await practiceName(registry)).toBe('unavailable');
  });

  it('the auth header, arguments and results never reach the log', async () => {
    const { t, mocks, admin, cap } = await setup();
    seedConnectorsFromEnv(t.db, t.deps.env, parseSettingsKey(t.deps.env.SETTINGS_KEY));
    t.deps.connectors.reload();
    const pms = t.deps.connectors.forRole('pms');
    expect(pms, 'a pms client').not.toBeNull();
    const page = await pms!.call('list_patients', { limit: 5 });
    expect(page.ok).toBe(true);
    const patient = page.ok ? page.value.patients.find((p) => p.phone !== null) : undefined;
    expect(patient, 'a fictional patient with a phone').toBeDefined();
    const found = await pms!.call('find_patient', { phone: patient!.phone!, last_name: patient!.last_name });
    expect(found.ok && found.value.matches.map((m) => m.id)).toContain(patient!.id);
    await pms!.call('get_patient', { patient_id: 'pat_does_not_exist' });

    // A connect that fails, with a token the log must not show either.
    const wrongToken = randomBytes(24).toString('hex');
    const id = t.deps.connectors.status()[0]!.integration_id!;
    const put = await t.app.inject({
      method: 'PUT',
      url: `/api/integrations/${id}/secrets/auth_header`,
      headers: { cookie: admin },
      payload: { value: `Bearer ${wrongToken}` },
    });
    expect(put.statusCode).toBe(204);
    expect((await t.deps.connectors.forRole('pms')!.call('get_practice', {})).ok).toBe(false);

    const text = cap.text();
    // The log saw the calls, by role and tool...
    expect(text).toContain('find_patient');
    expect(text).toContain('"role":"pms"');
    // ...and none of what they carried.
    for (const [what, value] of Object.entries({
      token: mocks.token('dentrix'),
      'wrong token': wrongToken,
      'full name': `${patient!.first_name} ${patient!.last_name}`,
      'last name': patient!.last_name,
      phone: patient!.phone!,
      'phone digits': patient!.phone!.slice(2),
      'patient id': patient!.id,
      'unknown patient id': 'pat_does_not_exist',
      'mcp path': '/mcp/dentrix',
    })) {
      expect(text.includes(value), what).toBe(false);
    }
  });
});
