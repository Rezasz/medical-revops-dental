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
      secrets: [
        { name: 'auth_header', set: true, updated_at: expect.any(String) },
        { name: 'webhook_secret', set: false, updated_at: null },
      ],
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
      expect.objectContaining({
        name: 'Our Dentrix',
        enabled: false,
        secrets: [
          { name: 'auth_header', set: false, updated_at: null },
          { name: 'webhook_secret', set: false, updated_at: null },
        ],
      }),
    ]);
  });

  it('SEED_CONNECTORS=none seeds nothing', () => {
    expect(seedConnectorsFromEnv(t.db, testEnv({ MOCKS_URL: 'http://localhost:4100', MOCK_DENTRIX_TOKEN: token }), key)).toEqual({ created: [] });
    expect(seedConnectorsFromEnv(t.db, testEnv(), key)).toEqual({ created: [] });
    expect(connectorRows()).toEqual([]);
  });

  describe('the reviews connector (FD-70)', () => {
    // Stand-ins made at run time, not credentials.
    const reviewsToken = randomBytes(24).toString('hex');
    const webhookSecret = randomBytes(24).toString('hex');
    const reviewsEnv = (over: Record<string, string | undefined> = {}) =>
      testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:4100', MOCK_REVIEWS_TOKEN: reviewsToken, MOCK_REVIEWS_WEBHOOK_SECRET: webhookSecret, ...over });
    const reviewsRow = () => connectorRows().find((r) => r.role === 'reviews');

    it('a blank token seeds no reviews connector', () => {
      expect(MOCK_CONNECTOR_SEEDS).toContainEqual({
        role: 'reviews',
        name: 'Review platforms (mock)',
        path: '/mcp/reviews',
        tokenEnv: 'MOCK_REVIEWS_TOKEN',
        webhookSecretEnv: 'MOCK_REVIEWS_WEBHOOK_SECRET',
      });
      expect(seedConnectorsFromEnv(t.db, reviewsEnv({ MOCK_REVIEWS_TOKEN: undefined }), key)).toEqual({ created: [] });
      expect(reviewsRow()).toBeUndefined();
    });

    it('a set token seeds one at MOCKS_URL + /mcp/reviews', () => {
      expect(seedConnectorsFromEnv(t.db, reviewsEnv({ MOCK_REVIEWS_WEBHOOK_SECRET: undefined }), key)).toEqual({ created: ['reviews'] });
      expect(reviewsRow()).toMatchObject({
        provider: 'mcp',
        name: 'Review platforms (mock)',
        enabled: true,
        config: { url: 'http://127.0.0.1:4100/mcp/reviews' },
        secrets: [
          { name: 'auth_header', set: true, updated_at: expect.any(String) },
          { name: 'webhook_secret', set: false, updated_at: null },
        ],
      });
      expect(readSecret(t.db, key, reviewsRow()!.id, 'auth_header')).toBe(`Bearer ${reviewsToken}`);
    });

    it('a set secret is sealed as webhook_secret and audited by name only; a second boot changes nothing', () => {
      expect(seedConnectorsFromEnv(t.db, reviewsEnv(), key)).toEqual({ created: ['reviews'] });
      const row = reviewsRow()!;
      expect(row.secrets).toEqual([
        { name: 'auth_header', set: true, updated_at: expect.any(String) },
        { name: 'webhook_secret', set: true, updated_at: expect.any(String) },
      ]);
      expect(readSecret(t.db, key, row.id, 'webhook_secret')).toBe(webhookSecret);
      const audit = t.db.prepare("SELECT actor_kind, action, detail FROM audit_log WHERE action LIKE 'integration.%' ORDER BY id").all() as {
        actor_kind: string;
        action: string;
        detail: string;
      }[];
      expect(audit.map((a) => [a.actor_kind, a.action, JSON.parse(a.detail) as unknown])).toEqual([
        ['system', 'integration.create', { kind: 'connector', provider: 'mcp' }],
        ['system', 'integration.secret_set', { secret: 'auth_header' }],
        ['system', 'integration.secret_set', { secret: 'webhook_secret' }],
        ['system', 'integration.enable', {}],
      ]);
      expect(JSON.stringify(audit)).not.toContain(webhookSecret);
      t.db.pragma('wal_checkpoint(TRUNCATE)');
      expect(readFileSync(t.file).includes(Buffer.from(webhookSecret))).toBe(false);

      const before = JSON.stringify([connectorRows(), t.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get()]);
      expect(seedConnectorsFromEnv(t.db, reviewsEnv(), key)).toEqual({ created: [] });
      expect(JSON.stringify([connectorRows(), t.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get()])).toBe(before);
    });
  });
});
