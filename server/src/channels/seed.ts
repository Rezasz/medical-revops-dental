// Seeds the mock SMS, email and voice channels at boot when SEED_CONNECTORS=mocks (spec §6.3), after the connector seed:
// enabled, sending from the practice profile's phone and email, their API key and webhook secret sealed in the
// integrations store, audited as the system's doing. The WhatsApp channel (FD-22) is seeded enabled beside them, with no
// config or secret: it is offered only once the business session is linked by QR. Idempotent: a role that has any
// channel row is left alone, so an admin's own channel, or a seeded one they changed or turned off, is never touched.

import { recordAudit } from '../audit/index.js';
import { tx, type Db } from '../db/core.js';
import type { Env } from '../env.js';
import { createIntegration, NameTakenError, setEnabled, setSecret } from '../integrations/store.js';
import { getPracticeProfile } from '../practice/profile.js';

type SeededChannel = 'sms' | 'email' | 'voice' | 'whatsapp' | 'social';

// One line per mock channel.
const MOCK_CHANNEL_SEEDS: readonly {
  role: 'sms' | 'email' | 'voice';
  provider: string;
  name: string;
  apiKeyEnv: 'MOCK_SMS_API_KEY' | 'MOCK_EMAIL_API_KEY' | 'MOCK_VOICE_API_KEY';
  webhookSecretEnv: 'MOCK_SMS_WEBHOOK_SECRET' | 'MOCK_EMAIL_WEBHOOK_SECRET' | 'MOCK_VOICE_WEBHOOK_SECRET';
}[] = [
  { role: 'sms', provider: 'mock_sms', name: 'Mock SMS', apiKeyEnv: 'MOCK_SMS_API_KEY', webhookSecretEnv: 'MOCK_SMS_WEBHOOK_SECRET' },
  { role: 'email', provider: 'mock_email', name: 'Mock email', apiKeyEnv: 'MOCK_EMAIL_API_KEY', webhookSecretEnv: 'MOCK_EMAIL_WEBHOOK_SECRET' },
  { role: 'voice', provider: 'mock_voice', name: 'Mock voice', apiKeyEnv: 'MOCK_VOICE_API_KEY', webhookSecretEnv: 'MOCK_VOICE_WEBHOOK_SECRET' },
];

export function seedChannelsFromEnv(db: Db, env: Env, key: Buffer): { created: SeededChannel[] } {
  const created: SeededChannel[] = [];
  if (env.SEED_CONNECTORS !== 'mocks' || !env.MOCKS_URL) return { created };
  const system = { kind: 'system' as const };
  const profile = getPracticeProfile(db);
  for (const seed of MOCK_CHANNEL_SEEDS) {
    const apiKey = env[seed.apiKeyEnv];
    const webhookSecret = env[seed.webhookSecretEnv];
    if (!apiKey || !webhookSecret) continue;
    const taken = db.prepare("SELECT 1 FROM integrations WHERE kind = 'channel' AND role = ? LIMIT 1").get(seed.role);
    if (taken) continue;
    const config = seed.role === 'email' ? { base_url: env.MOCKS_URL, from_address: profile.email } : { base_url: env.MOCKS_URL, from_number: profile.phone };
    try {
      tx(db, () => {
        const view = createIntegration(db, { kind: 'channel', provider: seed.provider, role: seed.role, name: seed.name, config });
        const target = { kind: 'integration', id: view.id };
        recordAudit(db, { actor: system, action: 'integration.create', target, detail: { kind: view.kind, provider: view.provider } });
        for (const [secret, value] of [
          ['api_key', apiKey],
          ['webhook_secret', webhookSecret],
        ] as const) {
          setSecret(db, key, view.id, secret, value);
          recordAudit(db, { actor: system, action: 'integration.secret_set', target, detail: { secret } });
        }
        setEnabled(db, view.id, true);
        recordAudit(db, { actor: system, action: 'integration.enable', target });
      });
      created.push(seed.role);
    } catch (err) {
      // Another integration already has the seed's name: leave it to the admin rather than stop the boot.
      if (err instanceof NameTakenError) continue;
      throw err;
    }
  }
  if (seedWhatsApp(db)) created.push('whatsapp');
  if (env.MOCK_SOCIAL_TOKEN && seedSocialInbox(db)) created.push('social');
  return { created };
}

/**
 * The website's chat channel (FD-67), every boot: added and enabled when no webchat channel exists, with no URL, sender
 * or key. One an admin turned off stays off. True when it was added.
 */
export function seedWebchatChannel(db: Db): boolean {
  if (db.prepare("SELECT 1 FROM integrations WHERE kind = 'channel' AND role = 'webchat' LIMIT 1").get()) return false;
  const system = { kind: 'system' as const };
  try {
    tx(db, () => {
      const view = createIntegration(db, { kind: 'channel', provider: 'webchat', role: 'webchat', name: 'Website chat', config: {} });
      const target = { kind: 'integration', id: view.id };
      recordAudit(db, { actor: system, action: 'integration.create', target, detail: { kind: view.kind, provider: view.provider } });
      setEnabled(db, view.id, true);
      recordAudit(db, { actor: system, action: 'integration.enable', target });
    });
    return true;
  } catch (err) {
    if (err instanceof NameTakenError) return false;
    throw err;
  }
}

/** The WhatsApp channel, enabled, unless a WhatsApp channel row exists. True when it was created. */
function seedWhatsApp(db: Db): boolean {
  if (db.prepare("SELECT 1 FROM integrations WHERE kind = 'channel' AND role = 'whatsapp' LIMIT 1").get()) return false;
  const system = { kind: 'system' as const };
  try {
    tx(db, () => {
      const view = createIntegration(db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'WhatsApp Business', config: {} });
      const target = { kind: 'integration', id: view.id };
      recordAudit(db, { actor: system, action: 'integration.create', target, detail: { kind: view.kind, provider: view.provider } });
      setEnabled(db, view.id, true);
      recordAudit(db, { actor: system, action: 'integration.enable', target });
    });
    return true;
  } catch (err) {
    if (err instanceof NameTakenError) return false;
    throw err;
  }
}

/**
 * The social inbox (FD-77), enabled, unless a social channel row exists: replies to social threads go through the
 * `social` connector, which the mocks' seed adds alongside. True when it was created.
 */
function seedSocialInbox(db: Db): boolean {
  if (db.prepare("SELECT 1 FROM integrations WHERE kind = 'channel' AND role = 'social' LIMIT 1").get()) return false;
  const system = { kind: 'system' as const };
  try {
    tx(db, () => {
      const view = createIntegration(db, { kind: 'channel', provider: 'social_inbox', role: 'social', name: 'Social inbox', config: {} });
      const target = { kind: 'integration', id: view.id };
      recordAudit(db, { actor: system, action: 'integration.create', target, detail: { kind: view.kind, provider: view.provider } });
      setEnabled(db, view.id, true);
      recordAudit(db, { actor: system, action: 'integration.enable', target });
    });
    return true;
  } catch (err) {
    if (err instanceof NameTakenError) return false;
    throw err;
  }
}
