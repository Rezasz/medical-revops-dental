import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, listIntegrations, readSecret } from '../integrations/store.js';
import { MOCK_CONNECTOR_SEEDS, seedConnectorsFromEnv } from './seed.js';

const key = parseSettingsKey(testEnv().SETTINGS_KEY);
// A stand-in made at run time, not a credential.
const token = randomBytes(24).toString('hex');
const mocksEnv = () => testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://localhost:4100', MOCK_DENTRIX_TOKEN: token });

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

const connectorRows = () => listIntegrations(t.db).filter((i) => i.kind === 'connector');

describe('seeding the mock connectors', () => {
  it('seeds the mock connectors once', () => {
    expect(MOCK_CONNECTOR_SEEDS).toContainEqual({ role: 'pms', name: 'Dentrix (mock)', path: '/mcp/dentrix', tokenEnv: 'MOCK_DENTRIX_TOKEN' });
    expect(seedConnectorsFromEnv(t.db, mocksEnv(), key)).toEqual({ created: ['pms'] });
    expect(seedConnectorsFromEnv(t.db, mocksEnv(), key)).toEqual({ created: [] });
    const rows = connectorRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: 'mcp',
      role: 'pms',
      name: 'Dentrix (mock)',
      enabled: true,
      status: 'untested',
      config: { url: 'http://localhost:4100/mcp/dentrix' },
      secrets: [{ name: 'auth_header', set: true, updated_at: expect.any(String) }],
    });
    // Sealed: the token is in no column of the database file, and opens to the header the mock expects.
    expect(readSecret(t.db, key, rows[0]!.id, 'auth_header')).toBe(`Bearer ${token}`);
    t.db.pragma('wal_checkpoint(TRUNCATE)');
    expect(readFileSync(t.file).includes(Buffer.from(token))).toBe(false);
    // Recorded as the system's doing, by ids and keys only.
    const audit = t.db.prepare("SELECT actor_kind, action, detail FROM audit_log WHERE action LIKE 'integration.%' ORDER BY id").all() as {
      actor_kind: string;
      action: string;
      detail: string;
    }[];
    expect(audit.map((a) => [a.actor_kind, a.action])).toEqual([
      ['system', 'integration.create'],
      ['system', 'integration.secret_set'],
      ['system', 'integration.enable'],
    ]);
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it('a role that already has a connector is left alone', () => {
    // Disabled, with no secret: an admin's own connector for the role, which the seed must not touch or add to.
    createIntegration(t.db, { kind: 'connector', provider: 'mcp', role: 'pms', name: 'Our Dentrix', config: { url: 'https://dentrix.example.com/mcp' } });
    expect(seedConnectorsFromEnv(t.db, mocksEnv(), key)).toEqual({ created: [] });
    expect(connectorRows()).toEqual([
      expect.objectContaining({ name: 'Our Dentrix', enabled: false, secrets: [{ name: 'auth_header', set: false, updated_at: null }] }),
    ]);
  });

  it('SEED_CONNECTORS=none seeds nothing', () => {
    expect(seedConnectorsFromEnv(t.db, testEnv({ MOCKS_URL: 'http://localhost:4100', MOCK_DENTRIX_TOKEN: token }), key)).toEqual({ created: [] });
    expect(seedConnectorsFromEnv(t.db, testEnv(), key)).toEqual({ created: [] });
    expect(connectorRows()).toEqual([]);
  });
});
