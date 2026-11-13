import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { listIntegrations } from '../integrations/store.js';
import { CONNECTOR_ROLES } from './roles.js';
import { seedConnectorsFromEnv } from './seed.js';

// FD-54 gives the app the three FD-53 roles; each is seeded from its own mock token, and a missing token seeds nothing.
const T = (n: string): string => `${n}-token-for-a-test-0123456789abcdef`;
const ALL = { MOCK_DENTRIX_TOKEN: T('dentrix'), MOCK_ELIGIBILITY_TOKEN: T('elig'), MOCK_PAYER_PORTAL_TOKEN: T('payer'), MOCK_REFERRAL_NETWORK_TOKEN: T('ref') };

const open: { deps: TestDeps; tmp: TmpDb }[] = [];
afterEach(async () => {
  for (const m of open.splice(0)) {
    await m.deps.connectors.close();
    m.tmp.cleanup();
  }
});

function seed(tokens: Record<string, string>): { created: string[]; urls: Record<string, string>; deps: TestDeps } {
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:4100', ...tokens });
  const made = makeDeps({ env });
  open.push(made);
  const { created } = seedConnectorsFromEnv(made.deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const urls = Object.fromEntries(listIntegrations(made.deps.db).map((i) => [String(i.role), String(i.config.url)]));
  return { created, urls, deps: made.deps };
}

describe('the eligibility, payer portal and referral network roles', () => {
  it('are roles of the registry with their own labels', () => {
    expect(Object.keys(CONNECTOR_ROLES)).toEqual(['pms', 'eligibility', 'payer_portal', 'referral_network', 'reviews', 'social', 'visibility', 'ads']);
    expect(CONNECTOR_ROLES.eligibility.label).toBe('Insurance eligibility');
    expect(Object.keys(CONNECTOR_ROLES.eligibility.tools)).toEqual(['list_supported_payers', 'check_eligibility']);
  });

  it('seed from their own tokens at the mocks\' paths, and a missing token seeds nothing for its role', () => {
    const all = seed(ALL);
    expect(all.created).toEqual(['pms', 'eligibility', 'payer_portal', 'referral_network']);
    expect(all.urls).toEqual({
      pms: 'http://127.0.0.1:4100/mcp/dentrix',
      eligibility: 'http://127.0.0.1:4100/mcp/eligibility',
      payer_portal: 'http://127.0.0.1:4100/mcp/payer-portal',
      referral_network: 'http://127.0.0.1:4100/mcp/referral-network',
    });
  });

  it('only the roles whose token is set are created', () => {
    expect(seed({ MOCK_DENTRIX_TOKEN: ALL.MOCK_DENTRIX_TOKEN }).created).toEqual(['pms']);
    const some = seed({ MOCK_DENTRIX_TOKEN: ALL.MOCK_DENTRIX_TOKEN, MOCK_ELIGIBILITY_TOKEN: ALL.MOCK_ELIGIBILITY_TOKEN });
    expect(some.created).toEqual(['pms', 'eligibility']);
    expect(some.deps.connectors.forRole('eligibility')).not.toBeNull();
    expect(some.deps.connectors.forRole('payer_portal')).toBeNull();
  });
});
