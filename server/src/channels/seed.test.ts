import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, listIntegrations, readSecret } from '../integrations/store.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import { seedChannelsFromEnv } from './seed.js';

const key = parseSettingsKey(testEnv().SETTINGS_KEY);
// Stand-ins made at run time, not credentials.
const values = {
  MOCK_SMS_API_KEY: randomBytes(24).toString('hex'),
  MOCK_SMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'),
  MOCK_EMAIL_API_KEY: randomBytes(24).toString('hex'),
  MOCK_EMAIL_WEBHOOK_SECRET: randomBytes(24).toString('hex'),
};
const mocksEnv = () => testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://localhost:4100', MOCK_DENTRIX_TOKEN: randomBytes(24).toString('hex'), ...values });

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

const channelRows = () => listIntegrations(t.db).filter((i) => i.kind === 'channel');

describe('seeding the mock channels', () => {
  it('SEED_CONNECTORS=mocks seeds the mock SMS and email channels once, enabled, with sealed secrets', () => {
    // An invented number and address: the seed reads them from the saved practice profile.
    savePracticeProfile(t.db, { ...DEFAULT_PRACTICE_PROFILE, phone: '+16025550111', email: 'desk@example.com' });
    expect(seedChannelsFromEnv(t.db, mocksEnv(), key)).toEqual({ created: ['sms', 'email', 'whatsapp'] });
    expect(seedChannelsFromEnv(t.db, mocksEnv(), key)).toEqual({ created: [] });
    const rows = channelRows();
    expect(rows).toHaveLength(3);
    // WhatsApp too, enabled, with no config and no secret: the business session linked by QR is its account.
    expect(rows.find((r) => r.role === 'whatsapp')).toMatchObject({ provider: 'whatsapp_business', name: 'WhatsApp Business', enabled: true, config: {}, secrets: [] });
    const sms = rows.find((r) => r.role === 'sms');
    const email = rows.find((r) => r.role === 'email');
    const secrets = [
      { name: 'api_key', set: true, updated_at: expect.any(String) },
      { name: 'webhook_secret', set: true, updated_at: expect.any(String) },
    ];
    expect(sms).toMatchObject({ provider: 'mock_sms', name: 'Mock SMS', enabled: true, config: { base_url: 'http://localhost:4100', from_number: '+16025550111' }, secrets });
    expect(email).toMatchObject({ provider: 'mock_email', name: 'Mock email', enabled: true, config: { base_url: 'http://localhost:4100', from_address: 'desk@example.com' }, secrets });

    // Sealed: each value opens from the store and is in no column of the database file.
    expect(readSecret(t.db, key, sms!.id, 'api_key')).toBe(values.MOCK_SMS_API_KEY);
    expect(readSecret(t.db, key, sms!.id, 'webhook_secret')).toBe(values.MOCK_SMS_WEBHOOK_SECRET);
    expect(readSecret(t.db, key, email!.id, 'api_key')).toBe(values.MOCK_EMAIL_API_KEY);
    expect(readSecret(t.db, key, email!.id, 'webhook_secret')).toBe(values.MOCK_EMAIL_WEBHOOK_SECRET);
    t.db.pragma('wal_checkpoint(TRUNCATE)');
    const file = readFileSync(t.file);
    for (const value of Object.values(values)) expect(file.includes(Buffer.from(value))).toBe(false);

    // Audited as the system's doing, by ids and keys only.
    const audit = t.db.prepare("SELECT actor_kind, action, detail FROM audit_log WHERE action LIKE 'integration.%' ORDER BY id").all() as {
      actor_kind: string;
      action: string;
    }[];
    const perChannel = [
      ['system', 'integration.create'],
      ['system', 'integration.secret_set'],
      ['system', 'integration.secret_set'],
      ['system', 'integration.enable'],
    ];
    expect(audit.map((a) => [a.actor_kind, a.action])).toEqual([
      ...perChannel,
      ...perChannel,
      ['system', 'integration.create'],
      ['system', 'integration.enable'],
    ]);
    for (const value of Object.values(values)) expect(JSON.stringify(audit)).not.toContain(value);
  });

  it('a role that already has a channel is left alone', () => {
    // Disabled, with no secret: an admin's own SMS channel, which the seed must not touch or add to.
    createIntegration(t.db, { kind: 'channel', provider: 'mock_sms', role: 'sms', name: 'Our SMS', config: { base_url: 'https://sms.example.com', from_number: '+16025550100' } });
    expect(seedChannelsFromEnv(t.db, mocksEnv(), key)).toEqual({ created: ['email', 'whatsapp'] });
    const sms = channelRows().filter((r) => r.role === 'sms');
    expect(sms).toEqual([expect.objectContaining({ name: 'Our SMS', enabled: false, secrets: [expect.objectContaining({ set: false }), expect.objectContaining({ set: false })] })]);
    // Without mocks, nothing is seeded.
    t.cleanup();
    t = tmpDb();
    expect(seedChannelsFromEnv(t.db, testEnv({ MOCKS_URL: 'http://localhost:4100', ...values }), key)).toEqual({ created: [] });
    expect(channelRows()).toEqual([]);
  });
});
