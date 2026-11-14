import { randomBytes } from 'node:crypto';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeWaSender, fakeWaSessions, TEST_SETTINGS_KEY, testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { Db } from '../db/core.js';
import type { Env } from '../env.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, RoleTakenError, setEnabled, setSecret } from '../integrations/store.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { channelOffer, createChannelRegistry } from './registry.js';

const key = parseSettingsKey(TEST_SETTINGS_KEY);
const silent = pino({ level: 'silent' });
// Stand-ins made at run time, not credentials.
const fresh = (): string => randomBytes(24).toString('hex');

let t: TmpDb | undefined;
let mocks: RunningMocks | undefined;
afterEach(async () => {
  t?.cleanup();
  t = undefined;
  await mocks?.close();
  mocks = undefined;
});

/** A channel integration as an admin would make one; the practice's invented number and address. */
function addChannel(
  db: Db,
  o: { channel: 'sms' | 'email'; name?: string; baseUrl?: string; apiKey?: string; webhookSecret?: string; enabled?: boolean },
): number {
  const sms = o.channel === 'sms';
  const view = createIntegration(db, {
    kind: 'channel',
    provider: sms ? 'mock_sms' : 'mock_email',
    role: o.channel,
    name: o.name ?? (sms ? 'Mock SMS' : 'Mock email'),
    config: sms
      ? { base_url: o.baseUrl ?? 'http://127.0.0.1:9', from_number: '+16025550100' }
      : { base_url: o.baseUrl ?? 'http://127.0.0.1:9', from_address: 'frontdesk@example.com' },
  });
  setSecret(db, key, view.id, 'api_key', o.apiKey ?? fresh());
  setSecret(db, key, view.id, 'webhook_secret', o.webhookSecret ?? fresh());
  if (o.enabled ?? true) setEnabled(db, view.id, true);
  return view.id;
}

const registryOver = (db: Db, env: Env = testEnv()) => createChannelRegistry({ db, env, log: silent, waSender: fakeWaSender(), waSessions: fakeWaSessions() });

describe('channel registry', () => {
  it('channelOffer names the offering integration and never hands out the provider', () => {
    t = tmpDb();
    const registry = registryOver(t.db);
    expect(channelOffer(registry, 'sms')).toBeNull();

    const smsId = addChannel(t.db, { channel: 'sms' });
    addChannel(t.db, { channel: 'email', enabled: false });
    registry.reload();

    const offer = channelOffer(registry, 'sms');
    expect(offer).toEqual({ integrationId: smsId });
    // Nothing on the answer can send: its only key is the id.
    expect(Object.keys(offer ?? {})).toEqual(['integrationId']);
    // A disabled channel, and a channel nobody set up, are not offered.
    expect(channelOffer(registry, 'email')).toBeNull();
    expect(channelOffer(registry, 'whatsapp')).toBeNull();
  });

  it('forChannel returns the enabled provider, or null', () => {
    t = tmpDb();
    const registry = registryOver(t.db);
    expect(registry.forChannel('sms')).toBeNull();
    expect(registry.webhookSecret('sms')).toBeNull();

    const smsSecret = fresh();
    const smsId = addChannel(t.db, { channel: 'sms', webhookSecret: smsSecret });
    addChannel(t.db, { channel: 'email', enabled: false });
    registry.reload();

    expect(registry.forChannel('sms')).toMatchObject({ channel: 'sms', integrationId: smsId, from: '+16025550100' });
    expect(registry.webhookSecret('sms')).toBe(smsSecret);
    // A disabled channel, and a channel nobody set up, hold nothing.
    expect(registry.forChannel('email')).toBeNull();
    expect(registry.webhookSecret('email')).toBeNull();
    expect(registry.forChannel('whatsapp')).toBeNull();
  });

  it('a change applies on reload without a restart', async () => {
    mocks = await startMocks({ modules: [messagingModule] });
    t = tmpDb();
    // SEED_CONNECTORS=mocks puts MOCKS_URL's host:port on the allowlist, as for connectors.
    const registry = registryOver(t.db, testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url }));
    const id = addChannel(t.db, { channel: 'sms', baseUrl: mocks.url, apiKey: fresh() });
    registry.reload();
    const to = '+16025550142';
    expect(registry.forChannel('sms')).not.toBeNull();
    await expect(registry.forChannel('sms')?.send(to, { body: 'Your visit is Tuesday.' })).rejects.toMatchObject({ code: 'unauthorized' });

    // The right key, then a reload: the next send uses it.
    setSecret(t.db, key, id, 'api_key', mocks.ctx.secret('MOCK_SMS_API_KEY'));
    const secret = fresh();
    setSecret(t.db, key, id, 'webhook_secret', secret);
    registry.reload();
    const sent = await registry.forChannel('sms')?.send(to, { body: 'Your visit is Tuesday.' });
    expect(sent?.provider_message_id).toBe(listMockMessages(mocks.ctx, { channel: 'sms' })[0]?.id);
    expect(registry.webhookSecret('sms')).toBe(secret);

    setEnabled(t.db, id, false);
    registry.reload();
    expect(registry.forChannel('sms')).toBeNull();
    expect(registry.webhookSecret('sms')).toBeNull();
  });

  it('one enabled channel per role', () => {
    t = tmpDb();
    const registry = registryOver(t.db);
    const first = addChannel(t.db, { channel: 'sms', name: 'Front desk SMS' });
    const second = addChannel(t.db, { channel: 'sms', name: 'Spare SMS', enabled: false });
    expect(() => setEnabled(t!.db, second, true)).toThrow(RoleTakenError);
    registry.reload();
    expect(registry.forChannel('sms')?.integrationId).toBe(first);
  });
});
